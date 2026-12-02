/**
 * Shared contracts for the profit (盈亏) workspace.
 *
 * Two independent systems feed one number:
 *  - 上游 (upstream): what metapi's own accounts were actually charged on each
 *    site, collected from the site's usage dashboard.
 *  - 下游 (downstream): what the sub2api site recorded as actually deducted from
 *    its own users, read from the site's database in read-only mode.
 *
 * Every field that can be unknown is `null`, never `0`: an unconfigured
 * database or an uncollected day must never look like "spent nothing".
 */

export type ProfitMode = 'today' | 'settled';

/** How one site's upstream figure was obtained. */
export type ProfitUpstreamStatus = 'settled' | 'in-day' | 'missing' | 'error' | 'unsupported';

export type ProfitUpstreamSite = {
  siteId: number;
  siteName: string;
  /** Sum of the site account's usage for the target day. `null` when unknown. */
  amount: number | null;
  status: ProfitUpstreamStatus;
  /** When the underlying figure was observed (ISO). */
  asOf: string | null;
  detail?: string;
};

export type ProfitUpstreamCoverage = {
  total: number;
  settled: number;
  /** Collected, but the observation predates the end of the target day. */
  stale: number;
  missing: number;
};

export type ProfitUpstream = {
  amount: number | null;
  sites: ProfitUpstreamSite[];
  coverage: ProfitUpstreamCoverage;
  oldestAsOf: string | null;
  newestAsOf: string | null;
};

export type ProfitDownstreamStatus = 'ok' | 'unconfigured' | 'error';

export type ProfitDownstreamSite = {
  siteId: number;
  siteName: string;
  amount: number | null;
  requests: number | null;
  status: ProfitDownstreamStatus;
  /**
   * `archive` means the figure came from this installation's own record of the
   * day, not from a live query. That is what keeps history readable after the
   * sub2api side deletes its usage logs.
   */
  source?: 'live' | 'archive';
  detail?: string;
};

export type ProfitDownstream = {
  amount: number | null;
  requests: number | null;
  /** Downstream spend whose usage row carries no group id. */
  unattributed: number;
  sites: ProfitDownstreamSite[];
  configuredSites: number;
  totalSites: number;
};

/**
 * Stable notice codes. The server never ships display copy: the web layer
 * maps each code to a translated sentence.
 */
export type ProfitNoticeCode =
  | 'downstream-db-unconfigured'
  | 'downstream-db-error'
  | 'upstream-not-collected'
  | 'upstream-in-day'
  | 'upstream-partial-coverage'
  | 'upstream-unsupported-platform'
  | 'downstream-unattributed'
  | 'profit-archived'
  | 'no-sites';

export type ProfitNotice = {
  code: ProfitNoticeCode;
  level: 'info' | 'warning' | 'error';
  siteId?: number;
  detail?: string;
};

export type ProfitGroupRow = {
  siteId: number;
  /** `null` = usage rows with no group id (deleted group or group-less key). */
  groupId: number | null;
  groupName: string;
  downstream: number;
  requests: number;
};

export type ProfitUserRow = {
  siteId: number;
  userId: number;
  userName: string;
  downstream: number;
  requests: number;
};

export type ProfitTotals = {
  /** downstream − upstream. `null` unless both sides are known. */
  amount: number | null;
  /** amount / downstream. `null` when downstream is 0 or unknown. */
  margin: number | null;
  /** Best/worst case. Equal to `amount` once the day is settled. */
  low: number | null;
  high: number | null;
};

export type ProfitOverview = {
  mode: ProfitMode;
  /** Target day in `YYYY-MM-DD`, interpreted in `timeZone`. */
  day: string;
  timeZone: string;
  generatedAt: string;
  upstream: ProfitUpstream;
  downstream: ProfitDownstream;
  profit: ProfitTotals;
  groups: ProfitGroupRow[];
  users: ProfitUserRow[];
  notices: ProfitNotice[];
  filters: {
    siteIds: number[];
    groupIds: number[];
    userIds: number[];
  };
};

/** One sub2api database configured for a site. */
export type ProfitDbConfigView = {
  siteId: number;
  configured: boolean;
  /** Host and database only — credentials are never echoed back. */
  host: string | null;
  database: string | null;
  updatedAt: string | null;
};

export type ProfitDbTestResult = {
  status: 'ok' | 'unconfigured' | 'error';
  latencyMs: number | null;
  serverVersion: string | null;
  tables: { usageLogs: boolean; groups: boolean; users: boolean };
  detail?: string;
};

export type ProfitGroupOption = {
  siteId: number;
  groupId: number;
  name: string;
  platform: string | null;
  status: string | null;
};

export type ProfitUserOption = {
  siteId: number;
  userId: number;
  name: string;
  email: string | null;
};

export type ProfitDimensions = {
  groups: ProfitGroupOption[];
  users: ProfitUserOption[];
  truncated: boolean;
};
