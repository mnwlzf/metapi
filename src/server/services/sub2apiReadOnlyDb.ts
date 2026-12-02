import pg from 'pg';
import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { upsertSetting } from '../db/upsertSetting.js';
import { encryptRandomCredential, readCredential } from '../shared/credentialCrypto.js';
import type { ProfitDbConfigView, ProfitDbTestResult } from '../shared/profit.js';

/**
 * Read-only connections to a sub2api site's PostgreSQL database.
 *
 * This module owns three invariants:
 *
 * 1. **A missing configuration is not an error.** Every accessor returns a
 *    typed result instead of throwing, so the profit workspace renders an
 *    "not connected yet" state rather than a failed request.
 * 2. **The session cannot write.** Connections are opened with
 *    `default_transaction_read_only=on` and a statement timeout, so a mistake
 *    upstream in the call chain still cannot mutate the operator's data.
 * 3. **The DSN is sealed at rest** with the `site.readonly_dsn` purpose key and
 *    is never echoed back to the browser — only host/database are exposed.
 */

const SETTING_PREFIX = 'sub2api_readonly_db_';
const STATEMENT_TIMEOUT_MS = 15_000;
const CONNECT_TIMEOUT_MS = 8_000;

export type ReadOnlyDbConfig = {
  dsn: string;
  updatedAt: string;
};

export type ReadOnlyDbTarget = {
  siteId: number;
  dsn: string;
};

export type ReadOnlyDbUnavailable = {
  status: 'unconfigured' | 'error';
  detail?: string;
};

type PoolEntry = {
  dsn: string;
  pool: pg.Pool;
};

const pools = new Map<number, PoolEntry>();

function settingKey(siteId: number): string {
  return `${SETTING_PREFIX}${siteId}`;
}

function isPostgresUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'postgres:' || url.protocol === 'postgresql:';
  } catch {
    return false;
  }
}

/** Reject anything that is not a PostgreSQL URL before it reaches a driver. */
export function normalizeDsn(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return isPostgresUrl(trimmed) ? trimmed : null;
}

export function describeDsn(dsn: string): { host: string | null; database: string | null } {
  try {
    const url = new URL(dsn);
    const database = url.pathname.replace(/^\//, '');
    return { host: url.host || null, database: database || null };
  } catch {
    return { host: null, database: null };
  }
}

/**
 * Read one site's stored DSN. Returns `null` when nothing was configured or the
 * stored envelope cannot be decrypted — both are "not configured", never fatal.
 */
export async function readDbConfig(siteId: number): Promise<ReadOnlyDbConfig | null> {
  const row = await db
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(eq(schema.settings.key, settingKey(siteId)))
    .get();
  if (!row?.value) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const sealed = (parsed as { dsn?: unknown }).dsn;
  if (typeof sealed !== 'string' || !sealed) return null;

  let dsn: string;
  try {
    dsn = readCredential(sealed, 'site.readonly_dsn');
  } catch {
    // Key rotation or a restored backup with a different secret: treat as
    // unconfigured so the operator can simply re-enter the connection string.
    return null;
  }
  if (!isPostgresUrl(dsn)) return null;
  const updatedAt = (parsed as { updatedAt?: unknown }).updatedAt;
  return { dsn, updatedAt: typeof updatedAt === 'string' ? updatedAt : '' };
}

export async function saveDbConfig(siteId: number, rawDsn: unknown): Promise<ProfitDbConfigView> {
  const dsn = normalizeDsn(rawDsn);
  if (!dsn) throw new Error('invalid-dsn');

  await upsertSetting(settingKey(siteId), {
    dsn: encryptRandomCredential(dsn, 'site.readonly_dsn'),
    updatedAt: new Date().toISOString(),
  });
  await closePool(siteId);
  return describeDbConfig(siteId);
}

export async function clearDbConfig(siteId: number): Promise<ProfitDbConfigView> {
  await upsertSetting(settingKey(siteId), null);
  await closePool(siteId);
  return describeDbConfig(siteId);
}

export async function describeDbConfig(siteId: number): Promise<ProfitDbConfigView> {
  const config = await readDbConfig(siteId);
  if (!config) {
    return { siteId, configured: false, host: null, database: null, updatedAt: null };
  }
  const { host, database } = describeDsn(config.dsn);
  return { siteId, configured: true, host, database, updatedAt: config.updatedAt || null };
}

async function closePool(siteId: number): Promise<void> {
  const entry = pools.get(siteId);
  if (!entry) return;
  pools.delete(siteId);
  try {
    await entry.pool.end();
  } catch {
    // A pool that already lost its sockets throws on end(); nothing to clean.
  }
}

/** Test seam: drop every cached pool (used between tests). */
export async function closeAllPools(): Promise<void> {
  const ids = [...pools.keys()];
  await Promise.all(ids.map((id) => closePool(id)));
}

function poolFor(siteId: number, dsn: string): pg.Pool {
  const existing = pools.get(siteId);
  if (existing && existing.dsn === dsn) return existing.pool;
  if (existing) {
    void existing.pool.end().catch(() => undefined);
    pools.delete(siteId);
  }
  const pool = new pg.Pool({
    connectionString: dsn,
    max: 2,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    application_name: 'metapi-profit-readonly',
    // Enforced by the server, not by our SQL: even a future bug cannot write.
    options: `-c statement_timeout=${STATEMENT_TIMEOUT_MS} -c default_transaction_read_only=on`,
  });
  // A pool without an error listener crashes the process on a dropped socket.
  pool.on('error', () => undefined);
  pools.set(siteId, { dsn, pool });
  return pool;
}

export type ReadOnlyQueryResult<T> =
  | { ok: true; rows: T[] }
  | { ok: false; status: 'unconfigured' | 'error'; detail?: string };

/**
 * Run one read-only query against a site database.
 *
 * Never throws for an unconfigured site or a connection failure: callers branch
 * on `ok` and surface a notice instead of failing the whole request.
 */
export async function querySiteDb<T extends pg.QueryResultRow>(
  siteId: number,
  text: string,
  params: unknown[] = [],
): Promise<ReadOnlyQueryResult<T>> {
  const config = await readDbConfig(siteId);
  if (!config) return { ok: false, status: 'unconfigured' };

  try {
    const result = await poolFor(siteId, config.dsn).query<T>(text, params);
    return { ok: true, rows: result.rows };
  } catch (error) {
    return { ok: false, status: 'error', detail: describePgError(error) };
  }
}

/** Keep driver internals out of the API response, but keep enough to debug. */
function describePgError(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  const message = error instanceof Error ? error.message : String(error);
  const trimmed = message.replace(/\s+/g, ' ').trim().slice(0, 200);
  return typeof code === 'string' && code ? `${code}: ${trimmed}` : trimmed;
}

export async function testDbConnection(siteId: number): Promise<ProfitDbTestResult> {
  const config = await readDbConfig(siteId);
  if (!config) {
    return {
      status: 'unconfigured',
      latencyMs: null,
      serverVersion: null,
      tables: { usageLogs: false, groups: false, users: false },
    };
  }
  return probeDsn(config.dsn);
}

/**
 * Probe a candidate DSN before it is saved, so the operator gets feedback
 * without persisting a connection string that does not work.
 */
export async function testDsnConnection(rawDsn: unknown): Promise<ProfitDbTestResult> {
  const dsn = normalizeDsn(rawDsn);
  if (!dsn) {
    return {
      status: 'error',
      latencyMs: null,
      serverVersion: null,
      tables: { usageLogs: false, groups: false, users: false },
      detail: 'invalid-dsn',
    };
  }
  return probeDsn(dsn);
}

async function probeDsn(dsn: string): Promise<ProfitDbTestResult> {
  const started = Date.now();
  const client = new pg.Client({
    connectionString: dsn,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    application_name: 'metapi-profit-readonly-probe',
    options: `-c statement_timeout=${STATEMENT_TIMEOUT_MS} -c default_transaction_read_only=on`,
  });
  try {
    await client.connect();
    const version = await client.query<{ server_version: string }>('SHOW server_version');
    const tables = await client.query<{ usage_logs: string | null; groups: string | null; users: string | null }>(
      `SELECT to_regclass('public.usage_logs')::text AS usage_logs,
              to_regclass('public.groups')::text AS groups,
              to_regclass('public.users')::text AS users`,
    );
    const row = tables.rows[0];
    return {
      status: 'ok',
      latencyMs: Date.now() - started,
      serverVersion: version.rows[0]?.server_version ?? null,
      tables: {
        usageLogs: Boolean(row?.usage_logs),
        groups: Boolean(row?.groups),
        users: Boolean(row?.users),
      },
    };
  } catch (error) {
    return {
      status: 'error',
      latencyMs: Date.now() - started,
      serverVersion: null,
      tables: { usageLogs: false, groups: false, users: false },
      detail: describePgError(error),
    };
  } finally {
    await client.end().catch(() => undefined);
  }
}
