import { db, schema } from '../db/index.js';
import type {
  ProfitDownstream,
  ProfitDownstreamSite,
  ProfitGroupRow,
  ProfitMode,
  ProfitNotice,
  ProfitOverview,
  ProfitUpstream,
  ProfitUpstreamSite,
  ProfitUpstreamStatus,
  ProfitUserRow,
} from '../shared/profit.js';
import { fetchDownstreamDay } from './downstreamUsageService.js';
import { readProfitDay, writeProfitDay, type ProfitDayRecord } from './profitDayStore.js';
import { getUsageCollectionConfig, listUsageCollectedRecords } from './usageCollectionStore.js';
import { shiftUsageDay, usageDay, zonedDayEndUtc } from './usageCollectionPolicy.js';
import { settleUsageDay } from './usageCollectionService.js';

/**
 * The profit workspace: one page that answers "did today (or that day) actually
 * make money".
 *
 * Upstream and downstream come from different systems with different clocks, so
 * this module never hides that:
 *
 *  - a **settled** day re-queries each site's daily aggregate after the day
 *    closed, which is idempotent and therefore exact;
 *  - **today** is a moving target: upstream lags its last collection, so the
 *    result carries a best/worst-case range instead of a single confident number.
 *
 * Unknown is always `null`. Nothing here ever substitutes zero for "we did not
 * look", because that is exactly what turns a data gap into a fake profit.
 */

const SUPPORTED_PLATFORM = 'sub2api';
const MAX_HISTORY_DAYS = 31;

export type ProfitQuery = {
  mode: ProfitMode;
  day?: string;
  siteIds?: number[];
  groupIds?: number[];
  userIds?: number[];
};

type SiteRow = { id: number; name: string; platform: string; status: string };

function parseDay(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  return shiftUsageDay(trimmed, 0) === trimmed ? trimmed : null;
}

export async function getProfitOverview(query: ProfitQuery): Promise<ProfitOverview> {
  const config = await getUsageCollectionConfig();
  const timeZone = config.timeZone || 'Asia/Shanghai';
  const today = usageDay(new Date(), timeZone);

  const settledDay = parseDay(query.day);
  const mode: ProfitMode = query.mode === 'settled' ? 'settled' : 'today';
  const day = mode === 'today' ? today : clampSettledDay(settledDay, today);

  const siteIds = normalizeIds(query.siteIds);
  const groupIds = normalizeIds(query.groupIds);
  const userIds = normalizeIds(query.userIds);

  const sites = await loadSites(siteIds);
  const filtered = groupIds.length > 0 || userIds.length > 0;
  // A closed day that was already archived is served from our own copy: the
  // sub2api side may have deleted its logs by now, and a filtered view cannot be
  // carved out of an unfiltered archive, so archives only serve the plain view.
  const archived = mode === 'settled' && day < today && !filtered
    ? await loadArchivedDays(day, sites)
    : new Map<number, ProfitDayRecord>();

  const upstream = mode === 'settled'
    ? await buildSettledUpstream(day, sites, archived)
    : await buildTodayUpstream(day, timeZone, sites);
  const downstream = await buildDownstream(day, timeZone, sites, groupIds, userIds, archived);

  const notices = buildNotices(mode, upstream, downstream, sites.length, archived.size);
  const profit = buildProfit(mode, upstream, downstream);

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
    filters: { siteIds, groupIds, userIds },
  };

  // Only an unfiltered view of a closed day is a faithful, durable record.
  if (!filtered && mode === 'settled' && day < today) await archiveProfitDay(overview, archived);
  return overview;
}

/** Read every archived record for `day`, keyed by site id. */
async function loadArchivedDays(day: string, sites: SiteRow[]): Promise<Map<number, ProfitDayRecord>> {
  const entries = await Promise.all(sites.map(async (site) => {
    const record = await readProfitDay(site.id, day);
    return record ? ([site.id, record] as const) : null;
  }));
  return new Map(entries.filter((entry): entry is readonly [number, ProfitDayRecord] => entry !== null));
}

/**
 * Copy a closed day into durable storage so the numbers survive the sub2api
 * retention cleanup.
 *
 * Only closed days are archived — today is recomputed live on every request and
 * must not churn the store. A `final` record (day closed, both sides known) is
 * never replaced: a later read that lost a side must not degrade history.
 */
async function archiveProfitDay(
  overview: ProfitOverview,
  archived: Map<number, ProfitDayRecord>,
): Promise<void> {
  const capturedAt = new Date().toISOString();
  await Promise.all(overview.downstream.sites.map(async (site) => {
    const existing = archived.get(site.siteId);
    if (existing?.final) return;

    const upstreamSite = overview.upstream.sites.find((row) => row.siteId === site.siteId);
    const downstreamKnown = site.status === 'ok' && site.amount !== null;
    // Nothing known and nothing to preserve: do not litter the store.
    if (!downstreamKnown && !existing) return;
    const upstreamAmount = upstreamSite?.amount ?? existing?.upstream.amount ?? null;
    const downstreamAmount = downstreamKnown ? site.amount as number : existing?.downstream?.amount ?? null;

    const record: ProfitDayRecord = {
      siteId: site.siteId,
      siteName: site.siteName,
      day: overview.day,
      timeZone: overview.timeZone,
      final: downstreamKnown && upstreamAmount !== null,
      capturedAt,
      downstream: downstreamAmount === null
        ? null
        : {
          amount: downstreamAmount,
          requests: site.requests ?? existing?.downstream?.requests ?? 0,
          unattributed: overview.groups
            .filter((row) => row.siteId === site.siteId && row.groupId === null)
            .reduce((total, row) => total + row.downstream, 0),
        },
      upstream: { amount: upstreamAmount },
      profit: {
        amount: downstreamAmount === null || upstreamAmount === null ? null : downstreamAmount - upstreamAmount,
        margin: downstreamAmount !== null && downstreamAmount > 0 && upstreamAmount !== null
          ? (downstreamAmount - upstreamAmount) / downstreamAmount
          : null,
      },
      groups: overview.groups.filter((row) => row.siteId === site.siteId),
      users: overview.users.filter((row) => row.siteId === site.siteId),
    };
    await writeProfitDay(record);
  }));
}

function clampSettledDay(value: string | null, today: string): string {
  const fallback = shiftUsageDay(today, -1);
  if (!value) return fallback;
  if (value >= today) return fallback;
  const earliest = shiftUsageDay(today, -MAX_HISTORY_DAYS);
  return value < earliest ? earliest : value;
}

function normalizeIds(value: number[] | undefined): number[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<number>();
  for (const item of value) {
    if (Number.isSafeInteger(item) && item > 0) seen.add(item);
  }
  return [...seen].sort((left, right) => left - right);
}

async function loadSites(siteIds: number[]): Promise<SiteRow[]> {
  const rows = await db
    .select({ id: schema.sites.id, name: schema.sites.name, platform: schema.sites.platform, status: schema.sites.status })
    .from(schema.sites)
    .all();
  return rows
    .filter((row: SiteRow) => (row.platform || '').toLowerCase() === SUPPORTED_PLATFORM && row.status !== 'disabled')
    .filter((row: SiteRow) => siteIds.length === 0 || siteIds.includes(row.id))
    .sort((left: SiteRow, right: SiteRow) => left.id - right.id);
}

type UpstreamBuild = {
  summary: ProfitUpstream;
  /** Known amounts only; a partial sum never pretends to be the total. */
  knownAmount: number;
  missingSites: number;
  oldestAsOfMs: number | null;
};

async function buildSettledUpstream(
  day: string,
  sites: SiteRow[],
  archived: Map<number, ProfitDayRecord>,
): Promise<UpstreamBuild> {
  if (sites.length === 0) return emptyUpstream();
  // Archived days are final: re-reading them would spend upstream budget for a
  // number we already own, and the upstream may no longer serve it.
  const pending = sites.filter((site) => !archived.get(site.id)?.final);
  const results = pending.length > 0 ? await settleUsageDay(day, pending.map((site) => site.id)) : [];
  const bySite = new Map<number, { amount: number; status: ProfitUpstreamStatus; asOf: string | null; detail?: string }>();

  for (const result of results) {
    const current = bySite.get(result.siteId);
    const amount = result.amount;
    const status: ProfitUpstreamStatus = result.status;
    const next = {
      amount: (current?.amount ?? 0) + (amount ?? 0),
      status: mergeStatus(current?.status, status),
      asOf: pickOldest(current?.asOf, result.asOf),
      detail: result.detail ?? current?.detail,
    };
    bySite.set(result.siteId, next);
  }

  const rows: ProfitUpstreamSite[] = sites.map((site) => {
    const archive = archived.get(site.id);
    if (archive?.final) {
      return {
        siteId: site.id,
        siteName: site.name,
        amount: archive.upstream.amount,
        status: 'settled',
        asOf: archive.capturedAt,
      };
    }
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
    knownAmount: 0,
    missingSites: 0,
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
      // A sum over a partial set is a floor, and the caller labels it as such
      // through `coverage`; the number itself is still the best known value.
      amount: rows.length === 0 ? null : knownAmount,
      sites: rows,
      coverage: { total: rows.length, settled, stale, missing },
      oldestAsOf,
      newestAsOf,
    },
    knownAmount,
    missingSites: missing,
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
};

async function buildDownstream(
  day: string,
  timeZone: string,
  sites: SiteRow[],
  groupIds: number[],
  userIds: number[],
  archived: Map<number, ProfitDayRecord>,
): Promise<DownstreamBuild> {
  if (sites.length === 0) {
    return {
      summary: { amount: null, requests: null, unattributed: 0, sites: [], configuredSites: 0, totalSites: 0 },
      groups: [],
      users: [],
    };
  }

  // Only sites that are not already archived need the sub2api database; after
  // its retention cleanup those rows no longer exist, which is the whole point
  // of the archive.
  const live = sites.filter((site) => !archived.get(site.id)?.final);
  const results = await Promise.all(live.map(async (site) => ({
    site,
    result: await fetchDownstreamDay({ siteId: site.id, day, timeZone, groupIds, userIds }),
  })));
  const liveBySite = new Map(results.map((entry) => [entry.site.id, entry.result]));

  const siteRows: ProfitDownstreamSite[] = [];
  const groupRows = new Map<string, ProfitGroupRow>();
  const userRows = new Map<string, ProfitUserRow>();
  let amount = 0;
  let requests = 0;
  let unattributed = 0;
  let known = 0;
  let configuredSites = 0;

  const mergeRow = (siteId: number, groupId: number | null, groupName: string, userId: number, userName: string, downstream: number, rowRequests: number) => {
    const groupKey = `${siteId}:${groupId ?? 'none'}`;
    const group = groupRows.get(groupKey) ?? {
      siteId,
      groupId,
      groupName: groupId === null ? '' : (groupName || `#${groupId}`),
      downstream: 0,
      requests: 0,
    };
    group.downstream += downstream;
    group.requests += rowRequests;
    groupRows.set(groupKey, group);

    const userKey = `${siteId}:${userId}`;
    const user = userRows.get(userKey) ?? {
      siteId,
      userId,
      userName: userName || `#${userId}`,
      downstream: 0,
      requests: 0,
    };
    user.downstream += downstream;
    user.requests += rowRequests;
    userRows.set(userKey, user);
  };

  for (const site of sites) {
    const archive = archived.get(site.id);
    if (archive?.final && archive.downstream) {
      configuredSites += 1;
      known += 1;
      amount += archive.downstream.amount;
      requests += archive.downstream.requests;
      unattributed += archive.downstream.unattributed;
      for (const row of archive.groups) {
        const groupKey = `${site.id}:${row.groupId ?? 'none'}`;
        const group = groupRows.get(groupKey) ?? {
          siteId: site.id,
          groupId: row.groupId,
          groupName: row.groupName,
          downstream: 0,
          requests: 0,
        };
        group.downstream += row.downstream;
        group.requests += row.requests;
        groupRows.set(groupKey, group);
      }
      for (const row of archive.users) {
        const userKey = `${site.id}:${row.userId}`;
        const user = userRows.get(userKey) ?? {
          siteId: site.id,
          userId: row.userId,
          userName: row.userName,
          downstream: 0,
          requests: 0,
        };
        user.downstream += row.downstream;
        user.requests += row.requests;
        userRows.set(userKey, user);
      }
      siteRows.push({
        siteId: site.id,
        siteName: site.name,
        amount: archive.downstream.amount,
        requests: archive.downstream.requests,
        status: 'ok',
        source: 'archive',
      });
      continue;
    }

    const result = liveBySite.get(site.id);
    if (!result || !result.ok) {
      siteRows.push({
        siteId: site.id,
        siteName: site.name,
        amount: null,
        requests: null,
        status: result?.status ?? 'error',
        source: 'live',
        detail: result?.detail,
      });
      if (result && result.status !== 'unconfigured') configuredSites += 1;
      continue;
    }
    configuredSites += 1;
    let siteAmount = 0;
    let siteRequests = 0;
    for (const row of result.rows) {
      siteAmount += row.downstream;
      siteRequests += row.requests;
      if (row.groupId === null) unattributed += row.downstream;
      mergeRow(site.id, row.groupId, row.groupName ?? '', row.userId, row.userName, row.downstream, row.requests);
    }
    amount += siteAmount;
    requests += siteRequests;
    known += 1;
    siteRows.push({
      siteId: site.id,
      siteName: site.name,
      amount: siteAmount,
      requests: siteRequests,
      status: 'ok',
      source: 'live',
    });
  }

  return {
    summary: {
      amount: known === 0 ? null : amount,
      requests: known === 0 ? null : requests,
      unattributed,
      sites: siteRows,
      configuredSites,
      totalSites: sites.length,
    },
    groups: [...groupRows.values()].sort((left, right) => right.downstream - left.downstream),
    users: [...userRows.values()].sort((left, right) => right.downstream - left.downstream),
  };
}

function buildProfit(mode: ProfitMode, upstream: UpstreamBuild, downstream: DownstreamBuild) {
  const down = downstream.summary.amount;
  const up = upstream.summary.amount;
  if (down === null || up === null) {
    return { amount: null, margin: null, low: null, high: null };
  }

  const amount = down - up;
  const margin = down > 0 ? amount / down : null;
  if (mode === 'settled') return { amount, margin, low: amount, high: amount };

  // Today: upstream is observed up to `oldestAsOf`, so everything after it is
  // missing. Extrapolate at the observed average rate for the low bound only,
  // and keep the un-extrapolated figure as the high bound.
  const elapsedMs = upstream.oldestAsOfMs === null ? null : Date.now() - upstream.oldestAsOfMs;
  if (elapsedMs === null || elapsedMs <= 0 || up <= 0) {
    return { amount, margin, low: null, high: amount };
  }
  const hoursElapsed = Math.max(elapsedMs / 3_600_000, 1 / 60);
  const ratePerHour = up / hoursElapsed;
  const tail = ratePerHour * (elapsedMs / 3_600_000);
  return { amount, margin, low: amount - tail, high: amount };
}

function buildNotices(
  mode: ProfitMode,
  upstream: UpstreamBuild,
  downstream: DownstreamBuild,
  siteCount: number,
  archivedCount: number,
): ProfitNotice[] {
  const notices: ProfitNotice[] = [];
  if (siteCount === 0) {
    notices.push({ code: 'no-sites', level: 'info' });
    return notices;
  }
  if (archivedCount > 0) {
    // Say so explicitly: these numbers no longer come from the live database.
    notices.push({ code: 'profit-archived', level: 'info' });
  }
  if (downstream.summary.configuredSites === 0) {
    notices.push({ code: 'downstream-db-unconfigured', level: 'info' });
  } else if (downstream.summary.sites.some((site) => site.status === 'error')) {
    notices.push({ code: 'downstream-db-error', level: 'error' });
  }
  if (upstream.summary.coverage.missing > 0) {
    notices.push({ code: 'upstream-not-collected', level: 'warning' });
  }
  if (upstream.summary.sites.some((site) => site.status === 'unsupported')) {
    notices.push({ code: 'upstream-unsupported-platform', level: 'warning' });
  }
  if (mode === 'today' && upstream.summary.coverage.stale > 0) {
    notices.push({ code: 'upstream-in-day', level: 'info' });
  }
  if (mode === 'settled' && upstream.summary.coverage.stale > 0) {
    notices.push({ code: 'upstream-partial-coverage', level: 'warning' });
  }
  if (downstream.summary.unattributed > 0) {
    notices.push({ code: 'downstream-unattributed', level: 'info' });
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
 * nobody looked, so a cleanup on the sub2api side cannot silently erase them.
 * Every day it touches is idempotent: an already-final record is left alone.
 */
export async function settleProfitDays(daysBack = 3): Promise<{ days: string[] }> {
  const config = await getUsageCollectionConfig();
  const timeZone = config.timeZone || 'Asia/Shanghai';
  const today = usageDay(new Date(), timeZone);
  const sites = await loadSites([]);
  if (sites.length === 0) return { days: [] };

  const days: string[] = [];
  for (let offset = 1; offset <= Math.max(1, daysBack); offset += 1) {
    const day = shiftUsageDay(today, -offset);
    const archived = await loadArchivedDays(day, sites);
    if (sites.every((site) => archived.get(site.id)?.final)) continue;
    // The overview persists closed days as a side effect of being computed.
    await getProfitOverview({ mode: 'settled', day });
    days.push(day);
  }
  return { days };
}
