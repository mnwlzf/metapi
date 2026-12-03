import { db, schema } from '../db/index.js';
import type {
  ProfitDownstream,
  ProfitExclusion,
  ProfitGroupRow,
  ProfitMode,
  ProfitNotice,
  ProfitOverview,
  ProfitUpstream,
  ProfitUpstreamSite,
  ProfitUpstreamStatus,
  ProfitUserRow,
} from '../shared/profit.js';
import { fetchDownstreamDay, type DownstreamUsageRow } from './downstreamUsageService.js';
import { readProfitDay, writeProfitDay, type ProfitDayGrainRow, type ProfitDayRecord } from './profitDayStore.js';
import { readProfitScope } from './profitScopeStore.js';
import { readProfitReportArchive } from './profitReportArchiveStore.js';
import { profitReportRevision } from './profitReportSnapshot.js';
import { buildProfitAnalytics } from './profitAnalytics.js';
import { getUsageCollectionConfig, listUsageCollectedRecords } from './usageCollectionStore.js';
import { shiftUsageDay, usageDay, zonedDayEndUtc } from './usageCollectionPolicy.js';
import { settleUsageDay } from './usageCollectionService.js';

/**
 * The profit workspace: one page that answers "did that day actually make money".
 *
 * The two sides are different shapes on purpose:
 *
 *  - **上游** is metapi's own sites: this installation pays each of them, so the
 *    cost is per site and always covers everything it consumes.
 *  - **下游** is one shared platform. Its total spend includes other sellers, so
 *    the operator declares which of its groups are theirs; only spend inside those
 *    groups counts as revenue. The excluded remainder is reported, never hidden.
 *
 * Upstream and downstream also have different clocks. A **settled** day re-queries
 * each site's daily aggregate after the day closed (idempotent, therefore exact)
 * and is copied into this installation's own store so it survives the downstream
 * platform's log retention. **Today** is a moving target and carries a range.
 *
 * Unknown is always `null`. Nothing here substitutes zero for "we did not look",
 * because that is exactly what turns a data gap into a fake profit.
 */

const SUPPORTED_PLATFORM = 'sub2api';

export type ProfitQuery = {
  mode: ProfitMode;
  day?: string;
  groupIds?: number[];
  userIds?: number[];
  /** Group × user pairs dropped from the downstream figure. */
  exclusions?: ProfitExclusion[];
};

type SiteRow = { id: number; name: string; platform: string; status: string };

function parseDay(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  return shiftUsageDay(trimmed, 0) === trimmed ? trimmed : null;
}

export async function getProfitOverview(query: ProfitQuery): Promise<ProfitOverview> {
  // Confirmed reports bypass today's timezone, sites, scope and all collectors.
  const requestedDay = parseDay(query.day);
  if (query.mode === 'settled' && requestedDay) {
    const frozen = await readProfitReportArchive(requestedDay);
    if (frozen) return frozen;
  }
  const config = await getUsageCollectionConfig();
  const timeZone = config.timeZone || 'Asia/Shanghai';
  const today = usageDay(new Date(), timeZone);

  const mode: ProfitMode = query.mode === 'settled' ? 'settled' : 'today';
  const day = mode === 'today' ? today : clampSettledDay(parseDay(query.day), today);
  const groupIds = normalizeIds(query.groupIds);
  // The saved list is the global default: a caller that says nothing about pairs
  // gets the operator's standing decisions, so they hold for every day instead of
  // being re-entered per view. An explicit list still wins.
  const savedScope = await readProfitScope();
  const exclusions = normalizeExclusions(query.exclusions ?? savedScope.exclusions);
  // Whole-group rules are standing accounting decisions, independent of URL
  // ownership filters, and apply equally to live and archived grain.
  const excludedGroupIds = normalizeIds(savedScope.excludedGroupIds);
  const closed = day < today;

  const sites = await loadSites();
  const storedDay = closed ? await readProfitDay(day) : null;
  const archive = storedDay?.timeZone === timeZone ? storedDay : null;

  const upstream = closed
    ? await buildSettledUpstream(day, sites, archive)
    : await buildTodayUpstream(day, timeZone, sites);

  const downstream = await buildDownstream({ day, timeZone, groupIds, exclusions, excludedGroupIds, archive });

  const notices = buildNotices(mode, upstream, downstream, sites.length);
  const profit = buildProfit(mode, upstream, downstream.summary);

  const overview: ProfitOverview = {
    mode,
    day,
    timeZone,
    generatedAt: new Date().toISOString(),
    upstream: upstream.summary,
    downstream: downstream.summary,
    profit,
    groups: downstream.groups,
    users: downstream.users,
    notices,
    filters: { groupIds, exclusions, excludedGroupIds },
    analytics: downstream.grain ? buildProfitAnalytics(downstream.grain, groupIds, exclusions, excludedGroupIds) : null,
  };

  // The archive always stores the complete grain: both the group scope and the
  // user exclusion are interpretations applied on read, not a slice of the data.
  if (closed) {
    await archiveDay({ day, timeZone, downstream, upstream, archive });
  }
  overview.revision = profitReportRevision(overview);
  return overview;
}

function clampSettledDay(value: string | null, today: string): string {
  const fallback = shiftUsageDay(today, -1);
  if (!value) return fallback;
  if (value >= today) return fallback;
  return value;
}

function normalizeIds(value: number[] | undefined): number[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<number>();
  for (const item of value) {
    if (Number.isSafeInteger(item) && item > 0) seen.add(item);
  }
  return [...seen].sort((left, right) => left - right);
}

function normalizeExclusions(value: ProfitExclusion[] | undefined): ProfitExclusion[] {
  if (!Array.isArray(value)) return [];
  const seen = new Map<string, ProfitExclusion>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const groupId = Number(item.groupId);
    const userId = Number(item.userId);
    if (!Number.isSafeInteger(groupId) || groupId <= 0) continue;
    if (!Number.isSafeInteger(userId) || userId <= 0) continue;
    seen.set(`${groupId}:${userId}`, { groupId, userId });
  }
  return [...seen.values()].sort((left, right) => (
    left.groupId - right.groupId || left.userId - right.userId
  ));
}

async function loadSites(): Promise<SiteRow[]> {
  const rows = await db
    .select({ id: schema.sites.id, name: schema.sites.name, platform: schema.sites.platform, status: schema.sites.status })
    .from(schema.sites)
    .all();
  return rows
    .filter((row: SiteRow) => (row.platform || '').toLowerCase() === SUPPORTED_PLATFORM && row.status !== 'disabled')
    .sort((left: SiteRow, right: SiteRow) => left.id - right.id);
}

type UpstreamBuild = {
  summary: ProfitUpstream;
  oldestAsOfMs: number | null;
};

async function buildSettledUpstream(
  day: string,
  sites: SiteRow[],
  archive: ProfitDayRecord | null,
): Promise<UpstreamBuild> {
  if (sites.length === 0) return emptyUpstream();

  // A final archive already owns the day's upstream figure: re-reading it would
  // spend upstream budget for a number we hold, and the site may no longer serve it.
  if (archive?.final && archive.upstream.amount !== null) {
    const rows: ProfitUpstreamSite[] = sites.map((site) => {
      const stored = archive.upstream.sites.find((entry) => entry.siteId === site.id);
      return {
        siteId: site.id,
        siteName: site.name,
        amount: stored?.amount ?? null,
        status: (stored?.status as ProfitUpstreamStatus) ?? 'missing',
        asOf: archive.capturedAt,
      };
    });
    return summarizeUpstream(rows);
  }

  const results = await settleUsageDay(day, sites.map((site) => site.id));
  const bySite = new Map<number, { amount: number; status: ProfitUpstreamStatus; asOf: string | null; detail?: string }>();

  for (const result of results) {
    const current = bySite.get(result.siteId);
    bySite.set(result.siteId, {
      amount: (current?.amount ?? 0) + (result.amount ?? 0),
      status: mergeStatus(current?.status, result.status),
      asOf: pickOldest(current?.asOf, result.asOf),
      detail: result.detail ?? current?.detail,
    });
  }

  const rows: ProfitUpstreamSite[] = sites.map((site) => {
    const entry = bySite.get(site.id);
    if (!entry) return { siteId: site.id, siteName: site.name, amount: null, status: 'missing', asOf: null };
    return {
      siteId: site.id,
      siteName: site.name,
      amount: entry.status === 'settled' || entry.status === 'in-day' ? entry.amount : null,
      status: entry.status,
      asOf: entry.asOf,
      detail: entry.detail,
    };
  });

  return summarizeUpstream(rows);
}

async function buildTodayUpstream(day: string, timeZone: string, sites: SiteRow[]): Promise<UpstreamBuild> {
  if (sites.length === 0) return emptyUpstream();
  const accounts = await db.select({ id: schema.accounts.id, siteId: schema.accounts.siteId }).from(schema.accounts).all();
  const siteByAccount = new Map<number, number>(accounts.map((row: { id: number; siteId: number }) => [row.id, row.siteId]));

  const records = await listUsageCollectedRecords();
  const perSite = new Map<number, { amount: number; asOf: string | null }>();
  for (const record of records) {
    if (record.kind !== 'stats' || record.day !== day || record.timeZone !== timeZone) continue;
    const siteId = siteByAccount.get(record.accountId);
    if (siteId === undefined || !sites.some((site) => site.id === siteId)) continue;
    const stats = record.data as { today?: { actualCost?: number | null } };
    const amount = stats?.today?.actualCost;
    if (typeof amount !== 'number' || !Number.isFinite(amount)) continue;
    const current = perSite.get(siteId);
    perSite.set(siteId, {
      amount: (current?.amount ?? 0) + amount,
      asOf: pickNewest(current?.asOf ?? null, record.fetchedAt),
    });
  }

  const rows: ProfitUpstreamSite[] = sites.map((site) => {
    const entry = perSite.get(site.id);
    if (!entry) return { siteId: site.id, siteName: site.name, amount: null, status: 'missing', asOf: null };
    return { siteId: site.id, siteName: site.name, amount: entry.amount, status: 'in-day', asOf: entry.asOf };
  });

  return summarizeUpstream(rows);
}

function emptyUpstream(): UpstreamBuild {
  return {
    summary: {
      amount: null,
      sites: [],
      coverage: { total: 0, settled: 0, stale: 0, missing: 0 },
      oldestAsOf: null,
      newestAsOf: null,
    },
    oldestAsOfMs: null,
  };
}

function summarizeUpstream(rows: ProfitUpstreamSite[]): UpstreamBuild {
  let knownAmount = 0;
  let settled = 0;
  let stale = 0;
  let missing = 0;
  let oldestAsOfMs: number | null = null;
  let oldestAsOf: string | null = null;
  let newestAsOf: string | null = null;

  for (const row of rows) {
    if (row.amount !== null) knownAmount += row.amount;
    if (row.status === 'settled') settled += 1;
    else if (row.status === 'in-day') stale += 1;
    else missing += 1;

    if (row.asOf) {
      const parsed = Date.parse(row.asOf);
      if (Number.isFinite(parsed) && (oldestAsOfMs === null || parsed < oldestAsOfMs)) {
        oldestAsOfMs = parsed;
        oldestAsOf = row.asOf;
      }
      newestAsOf = pickNewest(newestAsOf, row.asOf);
    }
  }

  return {
    summary: {
      amount: rows.length === 0 ? null : knownAmount,
      sites: rows,
      coverage: { total: rows.length, settled, stale, missing },
      oldestAsOf,
      newestAsOf,
    },
    oldestAsOfMs,
  };
}

function mergeStatus(left: ProfitUpstreamStatus | undefined, right: ProfitUpstreamStatus): ProfitUpstreamStatus {
  if (!left) return right;
  const rank: Record<ProfitUpstreamStatus, number> = {
    settled: 4, 'in-day': 3, missing: 2, error: 1, unsupported: 0,
  };
  return rank[right] < rank[left] ? right : left;
}

function pickNewest(left: string | null, right: string | null): string | null {
  if (!left) return right;
  if (!right) return left;
  return Date.parse(right) > Date.parse(left) ? right : left;
}

function pickOldest(left: string | null | undefined, right: string | null): string | null {
  if (!left) return right;
  if (!right) return left;
  return Date.parse(right) < Date.parse(left) ? right : left;
}

type DownstreamBuild = {
  summary: ProfitDownstream;
  groups: ProfitGroupRow[];
  users: ProfitUserRow[];
  /** The complete grain for the day, or `null` when it could not be read. */
  grain: ProfitDayGrainRow[] | null;
};

type DownstreamInput = {
  day: string;
  timeZone: string;
  groupIds: number[];
  /** Group × user pairs dropped from the downstream figure. */
  exclusions: ProfitExclusion[];
  excludedGroupIds: number[];
  archive: ProfitDayRecord | null;
};

async function buildDownstream(input: DownstreamInput): Promise<DownstreamBuild> {
  const grain = await resolveGrain(input);
  if (!grain.ok) {
    return {
      summary: {
        status: grain.status,
        amount: null,
        requests: null,
        excluded: 0,
        excludedByUser: 0,
        excludedByGroup: 0,
        configured: grain.status !== 'unconfigured',
        source: 'live',
        detail: grain.detail,
      },
      groups: [],
      users: [],
      grain: null,
    };
  }

  const rows = grain.rows;
  const hasScope = input.groupIds.length > 0;
  const scope = new Set(input.groupIds);
  // Exclusions are per pair: the same account can be mine in one group and a
  // paying customer in another.
  const excludedPairs = new Set(input.exclusions.map((pair) => `${pair.groupId}:${pair.userId}`));
  const excludedGroups = new Set(input.excludedGroupIds);

  const totalAll = rows.reduce((sum, row) => sum + row.downstream, 0);

  const groupMap = new Map<number | null, ProfitGroupRow>();
  const userMap = new Map<string, ProfitUserRow>();
  let scopedAmount = 0;
  let scopedRequests = 0;
  let inScopeAll = 0;
  let excludedByUser = 0;
  let excludedByGroup = 0;

  for (const row of rows) {
    const inScope = hasScope && row.groupId !== null && scope.has(row.groupId);
    const groupKey = row.groupId ?? 0;
    const pairKey = `${groupKey}:${row.userId}`;
    const userExcluded = excludedPairs.has(pairKey);
    const groupExcluded = row.groupId !== null && excludedGroups.has(row.groupId);

    if (inScope) {
      inScopeAll += row.downstream;
      if (groupExcluded) {
        excludedByGroup += row.downstream;
      } else if (userExcluded) {
        excludedByUser += row.downstream;
      } else {
        scopedAmount += row.downstream;
        scopedRequests += row.requests;
      }
      // Excluded pairs stay in the list, flagged, so the decision can be undone
      // from the same table.
      const user = userMap.get(pairKey) ?? {
        groupId: groupKey,
        groupName: row.groupName || (row.groupId === null ? '' : `#${row.groupId}`),
        userId: row.userId,
        userName: row.userName || `#${row.userId}`,
        downstream: 0,
        requests: 0,
        excluded: groupExcluded || userExcluded,
        excludedByGroup: groupExcluded,
      };
      user.downstream += row.downstream;
      user.requests += row.requests;
      user.excluded = groupExcluded || userExcluded;
      userMap.set(pairKey, user);
    }

    // The group list always shows every group with spend, so the operator can see
    // what they are excluding as well as what they own.
    const group = groupMap.get(row.groupId) ?? {
      groupId: row.groupId ?? 0,
      groupName: row.groupName || (row.groupId === null ? '' : `#${row.groupId}`),
      downstream: 0,
      revenue: 0,
      requests: 0,
      selected: row.groupId !== null && scope.has(row.groupId),
      excluded: groupExcluded,
    };
    group.downstream += row.downstream;
    if (inScope && !groupExcluded && !userExcluded) group.revenue += row.downstream;
    group.requests += row.requests;
    group.selected = group.groupId !== 0 && scope.has(group.groupId);
    groupMap.set(row.groupId, group);
  }

  return {
    summary: {
      status: 'ok',
      amount: hasScope ? scopedAmount : null,
      requests: hasScope ? scopedRequests : null,
      // Spend outside the claimed groups belongs to other sellers.
      excluded: hasScope ? totalAll - inScopeAll : 0,
      // Spend inside the claimed groups that the exclusion list removed.
      excludedByUser,
      excludedByGroup,
      configured: true,
      source: grain.archived ? 'archive' : 'live',
    },
    groups: [...groupMap.values()].sort((left, right) => right.downstream - left.downstream),
    users: [...userMap.values()].sort((left, right) => right.downstream - left.downstream),
    grain: rows,
  };
}

type GrainResult =
  | { ok: true; rows: ProfitDayGrainRow[]; archived: boolean }
  | { ok: false; status: 'unconfigured' | 'error'; detail?: string };

async function resolveGrain(input: DownstreamInput): Promise<GrainResult> {
  // Archived days are served from our own copy: the platform may have deleted the
  // rows already, and the grain is complete regardless of the current scope.
  if (input.archive?.final) {
    return { ok: true, rows: input.archive.rows, archived: true };
  }
  const result = await fetchDownstreamDay({
    day: input.day,
    timeZone: input.timeZone,
  });
  if (!result.ok) return { ok: false, status: result.status, detail: result.detail };
  return {
    ok: true,
    archived: false,
    rows: result.rows.map((row: DownstreamUsageRow): ProfitDayGrainRow => ({
      groupId: row.groupId,
      groupName: row.groupName ?? '',
      userId: row.userId,
      userName: row.userName,
      downstream: row.downstream,
      requests: row.requests,
      ...(row.usage ? { usage: row.usage } : {}),
    })),
  };
}

async function archiveDay(input: {
  day: string;
  timeZone: string;
  downstream: DownstreamBuild;
  upstream: UpstreamBuild;
  archive: ProfitDayRecord | null;
}): Promise<void> {
  // A final record is never replaced: a later read that lost a side must not
  // degrade history.
  if (input.archive?.final) return;
  const grain = input.downstream.grain;
  if (!grain || grain.length === 0) return;

  const capturedAt = new Date().toISOString();
  const upstreamSites = input.upstream.summary.sites.map((site) => ({
    siteId: site.siteId,
    siteName: site.siteName,
    amount: site.amount,
    status: site.status as string,
  }));

  await writeProfitDay({
    day: input.day,
    timeZone: input.timeZone,
    final: input.upstream.summary.amount !== null && input.upstream.summary.coverage.missing === 0
      && input.upstream.summary.coverage.stale === 0,
    capturedAt,
    rows: grain,
    upstream: { amount: input.upstream.summary.amount, sites: upstreamSites },
  });
}

function buildProfit(mode: ProfitMode, upstream: UpstreamBuild, downstream: ProfitDownstream) {
  const down = downstream.amount;
  const up = upstream.summary.amount;
  if (down === null || up === null) {
    return { amount: null, margin: null, low: null, high: null };
  }

  const amount = down - up;
  const margin = down > 0 ? amount / down : null;
  if (mode === 'settled') return { amount, margin, low: amount, high: amount };

  // Today: upstream is observed only up to `oldestAsOf`. Extrapolate at the
  // observed average rate for the low bound and keep the raw figure as the high
  // bound, so the range brackets the truth instead of asserting one number.
  const elapsedMs = upstream.oldestAsOfMs === null ? null : Date.now() - upstream.oldestAsOfMs;
  if (elapsedMs === null || elapsedMs <= 0 || up <= 0) {
    return { amount, margin, low: null, high: amount };
  }
  const hoursElapsed = Math.max(elapsedMs / 3_600_000, 1 / 60);
  const tail = (up / hoursElapsed) * (elapsedMs / 3_600_000);
  return { amount, margin, low: amount - tail, high: amount };
}

function buildNotices(
  mode: ProfitMode,
  upstream: UpstreamBuild,
  downstream: DownstreamBuild,
  siteCount: number,
): ProfitNotice[] {
  const notices: ProfitNotice[] = [];
  if (siteCount === 0) notices.push({ code: 'no-sites', level: 'info' });

  if (downstream.summary.status === 'error' || !downstream.summary.configured) {
    notices.push({
      code: downstream.summary.status === 'error' ? 'downstream-db-error' : 'downstream-db-unconfigured',
      level: downstream.summary.status === 'error' ? 'error' : 'info',
    });
  } else if (downstream.summary.amount === null) {
    // Without a group scope the platform total would include other sellers.
    notices.push({ code: 'downstream-scope-required', level: 'warning' });
  } else if (downstream.summary.source === 'archive') {
    notices.push({ code: 'profit-archived', level: 'info' });
  }

  if (upstream.summary.coverage.missing > 0) notices.push({ code: 'upstream-not-collected', level: 'warning' });
  if (upstream.summary.sites.some((site) => site.status === 'unsupported')) {
    notices.push({ code: 'upstream-unsupported-platform', level: 'warning' });
  }
  if (mode === 'today' && upstream.summary.coverage.stale > 0) {
    notices.push({ code: 'upstream-in-day', level: 'info' });
  }
  if (mode === 'settled' && upstream.summary.coverage.stale > 0) {
    notices.push({ code: 'upstream-partial-coverage', level: 'warning' });
  }
  return notices;
}

/** Exposed for the settled-day end check in tests. */
export function profitDayEnd(day: string, timeZone: string): Date {
  return zonedDayEndUtc(day, timeZone);
}

/**
 * Archive the last few closed days that nobody has opened yet.
 *
 * Opening the page archives the day it shows; this pass covers the days where
 * nobody looked, so the platform's retention cleanup cannot silently erase them.
 */
export async function settleProfitDays(daysBack = 3): Promise<{ days: string[] }> {
  const config = await getUsageCollectionConfig();
  const timeZone = config.timeZone || 'Asia/Shanghai';
  const today = usageDay(new Date(), timeZone);
  const sites = await loadSites();
  if (sites.length === 0) return { days: [] };

  const days: string[] = [];
  for (let offset = 1; offset <= Math.max(1, daysBack); offset += 1) {
    const day = shiftUsageDay(today, -offset);
    const archive = await readProfitDay(day);
    if (archive?.final) continue;
    // The overview archives closed days as a side effect of being computed.
    await getProfitOverview({ mode: 'settled', day });
    days.push(day);
  }
  return { days };
}
