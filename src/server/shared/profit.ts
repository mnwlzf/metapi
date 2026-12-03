/**
 * Shared contracts for the profit (盈亏) workspace.
 *
 * The two sides are structurally different and must not be modelled the same way:
 *
 *  - **上游**: metapi's own sites — the places this installation buys capacity.
 *    Many sites, one account each, cost per site.
 *  - **下游**: exactly ONE platform — the one this installation's downstream API
 *    keys are distributed to. That platform is shared with other sellers, so its
 *    *total* spend includes traffic that is not ours. The operator therefore
 *    declares which of its groups belong to them; only spend inside those groups
 *    counts as downstream revenue.
 *
 * Every value that is unknown is `null`, never `0`: an unconfigured database or an
 * unselected scope must never read as "spent nothing".
 */

export type ProfitMode = 'today' | 'settled';

/** How one site's upstream figure was obtained. */
export type ProfitUpstreamStatus = 'settled' | 'in-day' | 'missing' | 'error' | 'unsupported';

export type ProfitUpstreamSite = {
  siteId: number;
  siteName: string;
  amount: number | null;
  status: ProfitUpstreamStatus;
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

export type ProfitDownstream = {
  status?: ProfitDownstreamStatus;
  /**
   * Spend inside the selected groups, minus the excluded users. `null` when the
   * database is unreachable or no group has been declared as ours yet — in that
   * case there is no honest number to show.
   */
  amount: number | null;
  requests: number | null;
  /**
   * Spend on the same platform and day that the group scope deliberately
   * excludes: other sellers' keys. Shown so the exclusion is visible instead of
   * silent.
   */
  excluded: number;
  /** Spend inside claimed groups excluded by a whole-group rule. */
  excludedByGroup: number;
  /**
   * Spend inside the claimed groups that was dropped because the group×user pair
   * is on the exclusion list — for example the operator's own account in a group
   * whose usage costs nothing and must not be booked as revenue.
   */
  excludedByUser: number;
  configured: boolean;
  /** `archive` = read from this installation's record, not the live database. */
  source?: 'live' | 'archive';
  detail?: string;
};

/**
 * Stable notice codes. The server never ships display copy: the web layer maps
 * each code to a translated sentence.
 */
export type ProfitNoticeCode =
  | 'downstream-db-unconfigured'
  | 'downstream-db-error'
  | 'downstream-scope-required'
  | 'upstream-not-collected'
  | 'upstream-in-day'
  | 'upstream-partial-coverage'
  | 'upstream-unsupported-platform'
  | 'profit-archived'
  | 'no-sites';

export type ProfitNotice = {
  code: ProfitNoticeCode;
  level: 'info' | 'warning' | 'error';
  siteId?: number;
  detail?: string;
};

export type ProfitGroupRow = {
  groupId: number;
  groupName: string;
  downstream: number;
  /** Revenue after ownership, whole-group and pair exclusions. */
  revenue: number;
  requests: number;
  /** Whether this group is part of the operator's declared scope. */
  selected: boolean;
  /** Whole-group exclusion; ownership remains independent. */
  excluded: boolean;
};

export type ProfitUserRow = {
  /** The group this row belongs to: exclusions are decided per group × user. */
  groupId: number;
  groupName: string;
  userId: number;
  userName: string;
  downstream: number;
  requests: number;
  /** Whether this group × user pair is dropped from the downstream figure. */
  excluded: boolean;
  /** A whole-group rule takes precedence over this user's saved pair rule. */
  excludedByGroup: boolean;
};

/** One excluded group × user pair. */
export type ProfitExclusion = {
  groupId: number;
  userId: number;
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
  /** Fingerprint of the financial values and rules reviewed before confirmation. */
  revision?: string;
  archive?: { archivedAt: string; note: string; version: number; digest: string };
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
    groupIds: number[];
    /** Group × user pairs whose spend is dropped from the downstream figure. */
    exclusions: ProfitExclusion[];
    excludedGroupIds: number[];
  };
  /** Absent on archives captured before usage dimensions were collected. */
  analytics?: ProfitAnalytics | null;
};

export type ProfitArchiveSummary = {
  day: string;
  timeZone: string;
  archivedAt: string;
  note: string;
  revenue: number;
  upstream: number;
  profit: number;
};

export type ProfitUsageMetrics = {
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  listAmount: number;
  durationMs: number;
  durationSamples: number;
  firstTokenMs: number;
  firstTokenSamples: number;
};

export type ProfitUsageDimension = {
  model: string;
  hour: number;
  /** Sub2API: 0 = wallet, 1 = subscription; other values stay unknown. */
  billingType: number;
  metrics: ProfitUsageMetrics;
};

/** Complete downstream grain, retained independently of accounting rules. */
export type ProfitUsageGrain = {
  groupId: number | null;
  groupName: string;
  userId: number;
  userName: string;
  downstream: number;
  requests: number;
  usage?: ProfitUsageDimension;
};

export type ProfitUsageAggregate = ProfitUsageMetrics & {
  downstream: number;
  revenue: number;
  requests: number;
  includedRequests: number;
  balanceAmount: number;
  subscriptionAmount: number;
  otherBillingAmount: number;
};

export type ProfitAnalytics = {
  totals: ProfitUsageAggregate;
  models: Array<ProfitUsageAggregate & { model: string; users: number }>;
  groups: Array<ProfitUsageAggregate & { groupId: number; users: number; models: number }>;
  hours: Array<ProfitUsageAggregate & { hour: number }>;
  users: Array<ProfitUsageAggregate & { userId: number; userName: string; groups: number }>;
  activeUsers: number;
  includedUsers: number;
  topFiveUserShare: number | null;
  topModelShare: number | null;
};

/** One platform connection: a single sub2api database. */
export type ProfitDbConfigView = {
  configured: boolean;
  /** Host, port, database and user are shown back; the password never is. */
  host: string | null;
  port: string | null;
  database: string | null;
  user: string | null;
  updatedAt: string | null;
};

/** The five fields the connection form edits. */
export type ProfitDbFields = {
  host: string;
  port: string;
  database: string;
  user: string;
  /** Empty means "keep the stored password". */
  password: string;
};

export type ProfitDbTestResult = {
  status: 'ok' | 'unconfigured' | 'error';
  latencyMs: number | null;
  serverVersion: string | null;
  tables: { usageLogs: boolean; groups: boolean; users: boolean };
  detail?: string;
};

export type ProfitGroupOption = {
  groupId: number;
  name: string;
  platform: string | null;
  status: string | null;
};

export type ProfitUserOption = {
  userId: number;
  name: string;
  email: string | null;
};

export type ProfitDimensions = {
  groups: ProfitGroupOption[];
  users: ProfitUserOption[];
  truncated: boolean;
  status?: 'ok' | 'unconfigured' | 'error';
  detail?: string;
};

/**
 * Everything the exclusion config page needs, in one read.
 *
 * The catalog is the platform's own `groups` / `users` tables, not the rows that
 * happened to spend money on a chosen day: an exclusion has to be configurable
 * *before* the user shows up in a report — otherwise the first day you can
 * exclude someone is the first day they already cost you revenue.
 */
export type ProfitExclusionWorkspace = {
  status: 'ok' | 'unconfigured' | 'error';
  detail?: string;
  groups: ProfitGroupOption[];
  users: ProfitUserOption[];
  /** More users exist than the catalog page can list; narrow it with a search. */
  truncated: boolean;
  /** Groups already claimed as ours. Exclusions elsewhere are stored but inert. */
  groupIds: number[];
  exclusions: ProfitExclusion[];
  excludedGroupIds: number[];
};
