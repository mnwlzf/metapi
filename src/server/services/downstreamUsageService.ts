import type { ProfitDimensions, ProfitGroupOption, ProfitUserOption, ProfitUsageDimension } from '../shared/profit.js';
import { queryDownstreamDb } from './sub2apiReadOnlyDb.js';

/**
 * Downstream spend read from the single downstream platform.
 *
 * "Downstream" is `usage_logs.actual_cost`: what the platform actually deducted
 * from its users. `total_cost` is only a list-price reference, never revenue or
 * upstream cost. Model/hour/billing dimensions retain the original pair grain.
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
  usage?: ProfitUsageDimension;
};

export type DownstreamUsageResult =
  | { ok: true; rows: DownstreamUsageRow[] }
  | { ok: false; status: 'unconfigured' | 'error'; detail?: string };

export type DownstreamQueryInput = {
  day: string;
  timeZone: string;
};

type RawRow = {
  group_id: string | number | null;
  group_name: string | null;
  user_id: string | number;
  user_name: string | null;
  downstream: string | number;
  requests: string | number;
  model: string;
  hour: string | number;
  billing_type: string | number;
  input_tokens: string | number;
  output_tokens: string | number;
  cache_creation_tokens: string | number;
  cache_read_tokens: string | number;
  list_amount: string | number;
  duration_ms: string | number;
  duration_samples: string | number;
  first_token_ms: string | number;
  first_token_samples: string | number;
};

const DAY_BOUNDS_CTE = `
  WITH b AS (
    SELECT ($1::date::timestamp AT TIME ZONE $2) AS s,
           (($1::date + 1)::timestamp AT TIME ZONE $2) AS e
  )`;

/**
 * Every group × user row for the day, unfiltered.
 *
 * Neither the group scope nor the user exclusion is applied here: the archive
 * stores the full grain, so a scope or an exclusion chosen tomorrow can still be
 * applied to a day whose logs are gone. Both are decisions about interpretation,
 * not about what to fetch.
 */
export async function fetchDownstreamDay(input: DownstreamQueryInput): Promise<DownstreamUsageResult> {
  const text = `${DAY_BOUNDS_CTE}
    SELECT ul.group_id,
           g.name AS group_name,
           ul.user_id,
           COALESCE(NULLIF(u.username, ''), u.email, '') AS user_name,
           COALESCE(SUM(ul.actual_cost), 0)::float8 AS downstream,
           COUNT(*)::bigint AS requests,
           COALESCE(NULLIF(ul.requested_model, ''), ul.model) AS model,
           EXTRACT(HOUR FROM ul.created_at AT TIME ZONE $2)::int AS hour,
           ul.billing_type,
           COALESCE(SUM(ul.input_tokens), 0)::float8 AS input_tokens,
           COALESCE(SUM(ul.output_tokens), 0)::float8 AS output_tokens,
           COALESCE(SUM(ul.cache_creation_tokens), 0)::float8 AS cache_creation_tokens,
           COALESCE(SUM(ul.cache_read_tokens), 0)::float8 AS cache_read_tokens,
           COALESCE(SUM(ul.total_cost), 0)::float8 AS list_amount,
           COALESCE(SUM(ul.duration_ms) FILTER (WHERE ul.duration_ms >= 0), 0)::float8 AS duration_ms,
           COUNT(ul.duration_ms) FILTER (WHERE ul.duration_ms >= 0)::bigint AS duration_samples,
           COALESCE(SUM(ul.first_token_ms) FILTER (WHERE ul.first_token_ms >= 0), 0)::float8 AS first_token_ms,
           COUNT(ul.first_token_ms) FILTER (WHERE ul.first_token_ms >= 0)::bigint AS first_token_samples
    FROM usage_logs ul
    CROSS JOIN b
    LEFT JOIN groups g ON g.id = ul.group_id
    LEFT JOIN users u ON u.id = ul.user_id
    WHERE ul.created_at >= b.s AND ul.created_at < b.e
    GROUP BY ul.group_id, g.name, ul.user_id, u.username, u.email,
             COALESCE(NULLIF(ul.requested_model, ''), ul.model),
             EXTRACT(HOUR FROM ul.created_at AT TIME ZONE $2), ul.billing_type`;

  const result = await queryDownstreamDb<RawRow>(text, [input.day, input.timeZone]);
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
      usage: {
        model: row.model || '(unknown)',
        hour: toNumber(row.hour) ?? 0,
        billingType: toNumber(row.billing_type) ?? -1,
        metrics: {
          inputTokens: toNumber(row.input_tokens) ?? 0,
          outputTokens: toNumber(row.output_tokens) ?? 0,
          cacheCreationTokens: toNumber(row.cache_creation_tokens) ?? 0,
          cacheReadTokens: toNumber(row.cache_read_tokens) ?? 0,
          listAmount: toNumber(row.list_amount) ?? 0,
          durationMs: toNumber(row.duration_ms) ?? 0,
          durationSamples: toNumber(row.duration_samples) ?? 0,
          firstTokenMs: toNumber(row.first_token_ms) ?? 0,
          firstTokenSamples: toNumber(row.first_token_samples) ?? 0,
        },
      },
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
      ORDER BY id`,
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
