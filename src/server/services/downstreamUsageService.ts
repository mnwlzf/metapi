import type { ProfitDimensions, ProfitGroupOption, ProfitUserOption } from '../shared/profit.js';
import { queryDownstreamDb } from './sub2apiReadOnlyDb.js';

/**
 * Downstream spend read from the single downstream platform.
 *
 * "Downstream" is `usage_logs.actual_cost`: what the platform actually deducted
 * from its users. `total_cost` is list price and is deliberately not used.
 *
 * The platform is shared with other sellers, so a day's rows are aggregated per
 * group — the operator then declares which groups are theirs. Grabbing the grain
 * (group × user) rather than one total is what makes both the scope selection and
 * the per-day archive possible.
 *
 * The day window is resolved **inside PostgreSQL** from the IANA zone name, so a
 * DST transition can never produce a 23- or 25-hour window computed by us.
 */

export type DownstreamUsageRow = {
  groupId: number | null;
  groupName: string | null;
  userId: number;
  userName: string;
  downstream: number;
  requests: number;
};

export type DownstreamUsageResult =
  | { ok: true; rows: DownstreamUsageRow[] }
  | { ok: false; status: 'unconfigured' | 'error'; detail?: string };

export type DownstreamQueryInput = {
  day: string;
  timeZone: string;
  userIds: number[];
};

type RawRow = {
  group_id: string | number | null;
  group_name: string | null;
  user_id: string | number;
  user_name: string | null;
  downstream: string | number;
  requests: string | number;
};

const DAY_BOUNDS_CTE = `
  WITH b AS (
    SELECT ($1::date::timestamp AT TIME ZONE $2) AS s,
           (($1::date + 1)::timestamp AT TIME ZONE $2) AS e
  )`;

/**
 * Every group × user row for the day, unfiltered by group.
 *
 * The group scope is applied by the caller: the archive stores the full grain, so
 * a scope chosen tomorrow can still be restored for a day whose logs are gone.
 */
export async function fetchDownstreamDay(input: DownstreamQueryInput): Promise<DownstreamUsageResult> {
  const params: unknown[] = [input.day, input.timeZone];
  const conditions: string[] = ['ul.created_at >= b.s', 'ul.created_at < b.e'];
  if (input.userIds.length > 0) {
    params.push(input.userIds);
    conditions.push(`ul.user_id = ANY($${params.length}::bigint[])`);
  }

  const text = `${DAY_BOUNDS_CTE}
    SELECT ul.group_id,
           g.name AS group_name,
           ul.user_id,
           COALESCE(NULLIF(u.username, ''), u.email, '') AS user_name,
           COALESCE(SUM(ul.actual_cost), 0)::float8 AS downstream,
           COUNT(*)::bigint AS requests
    FROM usage_logs ul
    CROSS JOIN b
    LEFT JOIN groups g ON g.id = ul.group_id
    LEFT JOIN users u ON u.id = ul.user_id
    WHERE ${conditions.join(' AND ')}
    GROUP BY ul.group_id, g.name, ul.user_id, u.username, u.email`;

  const result = await queryDownstreamDb<RawRow>(text, params);
  if (!result.ok) return result;

  return {
    ok: true,
    rows: result.rows.map((row) => ({
      groupId: toNumber(row.group_id),
      groupName: row.group_name,
      userId: toNumber(row.user_id) ?? 0,
      userName: row.user_name || '',
      downstream: toNumber(row.downstream) ?? 0,
      requests: toNumber(row.requests) ?? 0,
    })),
  };
}

type GroupRow = {
  id: string | number;
  name: string | null;
  platform: string | null;
  status: string | null;
};

type UserRow = {
  id: string | number;
  name: string | null;
  email: string | null;
};

const DIMENSION_LIMIT = 1000;

export type DimensionsResult =
  | { ok: true; dimensions: ProfitDimensions }
  | { ok: false; status: 'unconfigured' | 'error'; detail?: string };

/**
 * Group and user pickers.
 *
 * Soft-deleted rows are excluded here on purpose: the picker lists what can still
 * be selected, while aggregation never filters on `deleted_at`, so historical
 * spend keeps its attribution.
 */
export async function fetchDimensions(search: string): Promise<DimensionsResult> {
  const trimmed = search.trim();
  const groups = await queryDownstreamDb<GroupRow>(
    `SELECT id, name, platform, status
       FROM groups
      WHERE deleted_at IS NULL
      ORDER BY id
      LIMIT ${DIMENSION_LIMIT}`,
  );
  if (!groups.ok) return groups;

  const userParams: unknown[] = [];
  let userWhere = 'deleted_at IS NULL';
  if (trimmed) {
    userParams.push(`%${trimmed.replace(/[%_]/g, (match) => `\\${match}`)}%`);
    userWhere += ' AND (email ILIKE $1 OR username ILIKE $1)';
  }
  const users = await queryDownstreamDb<UserRow>(
    `SELECT id, COALESCE(NULLIF(username, ''), email, '') AS name, email
       FROM users
      WHERE ${userWhere}
      ORDER BY id
      LIMIT ${DIMENSION_LIMIT + 1}`,
    userParams,
  );
  if (!users.ok) return users;

  const groupOptions: ProfitGroupOption[] = groups.rows.map((row) => ({
    groupId: toNumber(row.id) ?? 0,
    name: row.name || `#${row.id}`,
    platform: row.platform,
    status: row.status,
  }));
  const userOptions: ProfitUserOption[] = users.rows.slice(0, DIMENSION_LIMIT).map((row) => ({
    userId: toNumber(row.id) ?? 0,
    name: row.name || `#${row.id}`,
    email: row.email,
  }));

  return {
    ok: true,
    dimensions: { groups: groupOptions, users: userOptions, truncated: users.rows.length > DIMENSION_LIMIT },
  };
}

function toNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
