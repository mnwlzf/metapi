import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import type { ProfitGroupRow, ProfitUserRow } from '../shared/profit.js';
import { readAdminSnapshot, writeAdminSnapshot } from './adminSnapshotStore.js';

/**
 * Durable per-site, per-day profit records.
 *
 * Why this exists: the downstream side is read from the sub2api database, and
 * sub2api deletes `usage_logs` on its own retention schedule. Once those rows are
 * gone the day's downstream spend can never be recomputed. Every closed day is
 * therefore copied into this installation's own storage as soon as it is seen,
 * and later reads prefer the archived copy over a live query.
 *
 * Stored through the durable admin-snapshot table (the same mechanism the
 * consumption collector uses for history), retained well past any sub2api
 * cleanup window.
 */

export const PROFIT_DAY_NAMESPACE = 'profit-day';
const RETENTION_DAYS = 400;

export type ProfitDayRecord = {
  siteId: number;
  siteName: string;
  /** Local day in `timeZone`. */
  day: string;
  timeZone: string;
  /**
   * A closed day whose both sides are known. Final records are never replaced
   * by a later, poorer read.
   */
  final: boolean;
  capturedAt: string;
  downstream: { amount: number; requests: number; unattributed: number } | null;
  upstream: { amount: number | null };
  profit: { amount: number | null; margin: number | null };
  groups: ProfitGroupRow[];
  users: ProfitUserRow[];
};

function keyFor(siteId: number, day: string): string {
  return `${siteId}:${day}`;
}

function parseKey(raw: string): { siteId: number; day: string } | null {
  // Snapshot keys are JSON-encoded by the store, so strip the surrounding quotes.
  const key = raw.replace(/^"|"$/g, '');
  const separator = key.indexOf(':');
  if (separator <= 0) return null;
  const siteId = Number(key.slice(0, separator));
  const day = key.slice(separator + 1);
  if (!Number.isSafeInteger(siteId) || siteId <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  return { siteId, day };
}

export async function readProfitDay(siteId: number, day: string): Promise<ProfitDayRecord | null> {
  const record = await readAdminSnapshot<ProfitDayRecord>({
    namespace: PROFIT_DAY_NAMESPACE,
    key: keyFor(siteId, day),
  });
  const payload = record?.payload;
  if (!payload || payload.siteId !== siteId || payload.day !== day) return null;
  return payload;
}

export async function writeProfitDay(record: ProfitDayRecord): Promise<void> {
  const captured = new Date(record.capturedAt);
  const capturedMs = Number.isFinite(captured.getTime()) ? captured.getTime() : Date.now();
  const retainUntil = new Date(capturedMs + RETENTION_DAYS * 86_400_000).toISOString();
  await writeAdminSnapshot<ProfitDayRecord>(
    { namespace: PROFIT_DAY_NAMESPACE, key: keyFor(record.siteId, record.day) },
    {
      payload: record,
      generatedAt: new Date(capturedMs).toISOString(),
      expiresAt: retainUntil,
      staleUntil: retainUntil,
    },
  );
}

/** Every archived site record for one day (used by the history view and the catch-up pass). */
export async function listProfitDays(day: string): Promise<ProfitDayRecord[]> {
  const rows = await db
    .select({ snapshotKey: schema.adminSnapshots.snapshotKey })
    .from(schema.adminSnapshots)
    .where(eqNamespace())
    .all();

  const wanted = rows
    .map((row: { snapshotKey: string }) => parseKey(row.snapshotKey))
    .filter((parsed: { siteId: number; day: string } | null): parsed is { siteId: number; day: string } => (
      parsed !== null && parsed.day === day
    ));

  const records = await Promise.all(
    wanted.map((entry) => readProfitDay(entry.siteId, entry.day)),
  );
  return records.filter((record): record is ProfitDayRecord => record !== null);
}

function eqNamespace() {
  return eq(schema.adminSnapshots.namespace, PROFIT_DAY_NAMESPACE);
}
