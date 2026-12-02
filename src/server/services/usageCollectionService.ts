import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { upsertSetting } from '../db/upsertSetting.js';
import type { UsageAccountState, UsageAccountView, UsageCollectedRecord, UsageCollectionConfig, UsageCollectionPolicy, UsageDataset, UsageKey, UsageKeyCatalog, UsageOverview, UsageTaskKind } from '../shared/upstreamUsage.js';
import { getAdapter } from './platforms/index.js';
import { UsageDashboardError } from './platforms/usageDashboard.js';
import { getCredentialModeFromExtraConfig, getPlatformUserIdFromExtraConfig, getSub2ApiAuthFromExtraConfig, resolveProxyUrlFromExtraConfig } from './accountExtraConfig.js';
import { withAccountProxyOverride } from './siteProxy.js';
import { refreshSub2ApiManagedSessionSingleflight } from './sub2apiRefreshSingleflight.js';
import { getUsageCollectionConfig, listUsageCollectedRecords, readUsageAccountState, readUsageCollectedRecord, readUsageSetting, storeUsageAccountState, storeUsageCollectedRecord, storeUsageCollectionConfig } from './usageCollectionStore.js';
import { nextUsageCollectionAt, shiftUsageDay, usageDay, usageTaskInterval, validateUsageConfig, validateUsageRange, zonedDayEndUtc } from './usageCollectionPolicy.js';
import { appendUsageCatalogPage, appendUsageKeyBatch, needsUsageKeyCatalog, usageKeyBatch } from './usageKeyCollection.js';

type Account = typeof schema.accounts.$inferSelect;
type Site = typeof schema.sites.$inferSelect;
type Candidate = { account: Account; site: Site; origin: string; identity: string; policy: UsageCollectionPolicy; duplicateOf: number | null; reason: string | null };
type OriginState = { requestTimes: number[]; nextAt: number; cooldownUntil: number; blocked?: string };
const kinds: UsageTaskKind[] = ['stats', 'keys', 'models', 'catalog'];
const ORIGINS_KEY = 'usage_collection_origins';
let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<void> | null = null;
let stopping = false;
let mutationQueue: Promise<unknown> = Promise.resolve();
let originWrites: Promise<unknown> = Promise.resolve();

function persistOrigins(origins: Record<string, OriginState>): Promise<void> {
  const pending = originWrites.then(() => upsertSetting(ORIGINS_KEY, origins));
  originWrites = pending.catch(() => undefined);
  return pending;
}

function serializeMutation<T>(callback: () => Promise<T>): Promise<T> {
  const pending = mutationQueue.then(callback, callback);
  mutationQueue = pending.catch(() => undefined);
  return pending;
}

function initialState(now: number): UsageAccountState {
  return {
    tasks: Object.fromEntries(kinds.map((kind, index) => [kind, { nextAt: now + 30_000 + Math.random() * 150_000 + index * 20_000, failures: 0 }])) as UsageAccountState['tasks'],
    cooldownUntil: 0, requestTimes: [], historyRequests: 0, pendingDays: [],
  };
}

function upstreamIdentity(account: Account): string {
  const configured = getPlatformUserIdFromExtraConfig(account.extraConfig);
  if (configured) return `user:${configured}`;
  // Claims are used only to prevent double counting, never as authentication.
  try {
    const claims = JSON.parse(Buffer.from(account.accessToken.split('.')[1], 'base64url').toString());
    const id = claims.sub ?? claims.user_id;
    if (typeof id === 'string' || typeof id === 'number') return `user:${id}`;
  } catch { /* opaque session credential */ }
  return `credential:${createHash('sha256').update(account.accessToken || String(account.id)).digest('hex')}`;
}

async function candidates(config: UsageCollectionConfig): Promise<Candidate[]> {
  const rows = await db.select().from(schema.accounts).innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id)).all();
  const seen = new Map<string, number>();
  return rows.filter((row: { accounts: Account; sites: Site }) => row.accounts.status === 'active' && row.sites.status !== 'disabled')
    .sort((a: { accounts: Account }, b: { accounts: Account }) => a.accounts.id - b.accounts.id)
    .map((row: { accounts: Account; sites: Site }) => {
      const account = row.accounts; const site = row.sites;
      let origin: string;
      try { origin = new URL(site.url).origin.toLowerCase(); } catch { origin = site.url; }
      const identity = `${origin}:${upstreamIdentity(account)}`;
      const adapter = getAdapter(site.platform);
      const reason = !adapter?.getUsageDashboard ? '该平台尚不支持实际消费汇总' :
        getCredentialModeFromExtraConfig(account.extraConfig) === 'apikey' || !account.accessToken ? '需要账号登录凭证，API Key 连接无法读取账号汇总' : null;
      const duplicateOf = reason ? null : seen.get(identity) ?? null;
      if (!reason && !duplicateOf) seen.set(identity, account.id);
      return { account, site, origin, identity, policy: { ...config.defaults, ...config.sites[String(site.id)] }, duplicateOf, reason };
    });
}

export async function getUsageOverview(): Promise<UsageOverview> {
  const config = await getUsageCollectionConfig();
  const timeZone = config.timeZone || 'Asia/Shanghai';
  const rows = await candidates(config);
  const records = await listUsageCollectedRecords();
  const origins = await readUsageSetting<Record<string, OriginState>>(ORIGINS_KEY) || {};
  const ids = new Set(rows.filter((row) => !row.duplicateOf && !row.reason).map((row) => row.account.id));
  const accounts: UsageAccountView[] = await Promise.all(rows.map(async (row) => ({
    accountId: row.account.id, siteId: row.site.id, siteName: row.site.name,
    accountName: row.account.username || `账号 ${row.account.id}`, balance: row.account.balance,
    supported: !row.reason, duplicateOf: row.duplicateOf, reason: row.reason, policy: row.policy,
    state: await (async () => {
      const state = await readUsageAccountState(row.account.id);
      if (!state) return null;
      const origin = origins[row.origin];
      state.cooldownUntil = Math.max(state.cooldownUntil, origin?.cooldownUntil || 0);
      state.blocked ||= origin?.blocked;
      const now = Date.now();
      const accountTimes = recent(state.requestTimes, now);
      const originTimes = recent(origin?.requestTimes || [], now);
      const budgetAt = Math.max(
        accountTimes.length >= row.policy.accountHourlyBudget ? accountTimes[0] + 3600_000 : 0,
        originTimes.length >= row.policy.originHourlyBudget ? originTimes[0] + 3600_000 : 0,
      );
      for (const task of Object.values(state.tasks)) task.nextAt = Math.max(task.nextAt, state.cooldownUntil, origin?.nextAt || 0, budgetAt);
      return state;
    })(),
  })));
  return {
    timeZone, today: usageDay(new Date(), timeZone), accounts,
    records: records.filter((record) => ids.has(record.accountId) && record.timeZone === timeZone && record.day >= shiftUsageDay(usageDay(new Date(), timeZone), -30)),
  };
}

async function updateConfig(input: unknown): Promise<UsageCollectionConfig> {
  const config = validateUsageConfig(input);
  const previous = await getUsageCollectionConfig();
  await storeUsageCollectionConfig(config);
  for (const row of await candidates(config)) {
    const state = await readUsageAccountState(row.account.id);
    if (!state) continue;
    const oldPolicy = { ...previous.defaults, ...previous.sites[String(row.site.id)] };
    if (previous.timeZone === config.timeZone && JSON.stringify(oldPolicy) === JSON.stringify(row.policy)) continue;
    for (const kind of kinds) state.tasks[kind].nextAt = nextUsageCollectionAt(Date.now(), usageTaskInterval(kind, row.policy), row.policy.jitterPercent);
    await storeUsageAccountState(row.account.id, state);
  }
  return config;
}

async function queueSync(input: { siteId?: number; start?: string; end?: string; resume?: boolean }): Promise<{ queued: number }> {
  const config = await getUsageCollectionConfig();
  const timeZone = config.timeZone || 'Asia/Shanghai'; const today = usageDay(new Date(), timeZone);
  if (input.start || input.end) validateUsageRange(input.start || '', input.end || '', today);
  const origins = await readUsageSetting<Record<string, OriginState>>(ORIGINS_KEY) || {};
  let queued = 0;
  for (const row of await candidates(config)) {
    if (row.reason || row.duplicateOf || !row.policy.enabled || (input.siteId && row.site.id !== input.siteId)) continue;
    const state = await readUsageAccountState(row.account.id) || initialState(Date.now());
    if (input.resume) {
      delete state.blocked;
      delete state.authRefreshPending; delete state.authRefreshAttempted;
      for (const task of Object.values(state.tasks)) { delete task.paused; delete task.error; }
      if (origins[row.origin]) delete origins[row.origin].blocked;
    }
    if (state.blocked || origins[row.origin]?.blocked) continue;
    if (input.start && input.end) {
      for (let day = input.start; day <= input.end; day = shiftUsageDay(day, 1)) {
        if (!state.pendingDays.includes(day)) state.pendingDays.push(day);
      }
    } else {
      // Repeated clicks retain the existing earlier task rather than multiplying requests.
      for (const kind of kinds) state.tasks[kind].nextAt = Math.min(state.tasks[kind].nextAt, Date.now() + 5000 + Math.random() * 25_000);
    }
    await storeUsageAccountState(row.account.id, state); queued++;
  }
  await persistOrigins(origins);
  return { queued };
}

function recent(times: number[], now: number): number[] { return times.filter((time) => time > now - 3600_000); }

async function collectOne(row: Candidate, state: UsageAccountState, origins: Record<string, OriginState>, kind: UsageTaskKind, day: string, history: boolean, timeZone: string, catalogRecord?: UsageCollectedRecord) {
  const now = Date.now();
  const origin = origins[row.origin]; const task = state.tasks[kind];
  state.requestTimes = recent(state.requestTimes, now); origin.requestTimes = recent(origin.requestTimes, now);
  if (state.requestTimes.length >= row.policy.accountHourlyBudget || origin.requestTimes.length >= row.policy.originHourlyBudget) return;
  // Persist reservation before sending so a restart cannot reset the hourly budget.
  state.requestTimes.push(now); origin.requestTimes.push(now);
  origin.nextAt = now + (row.policy.gapMinSeconds + Math.random() * (row.policy.gapMaxSeconds - row.policy.gapMinSeconds)) * 1000;
  if (history) state.historyRequests++;
  task.lastAttemptAt = new Date(now).toISOString();
  await storeUsageAccountState(row.account.id, state);
  await persistOrigins(origins);
  try {
    if (state.authRefreshPending) {
      await withAccountProxyOverride(resolveProxyUrlFromExtraConfig(row.account.extraConfig), () => refreshSub2ApiManagedSessionSingleflight({
        account: row.account, site: row.site, currentAccessToken: row.account.accessToken, currentExtraConfig: row.account.extraConfig,
      }));
      state.authRefreshPending = false; state.authRefreshAttempted = true;
      // The original read remains queued; refresh is its own budgeted, spaced request.
      return;
    }
    const adapter = getAdapter(row.site.platform)!;
    let data: UsageDataset | null = null;
    await withAccountProxyOverride(resolveProxyUrlFromExtraConfig(row.account.extraConfig), async () => {
      if (kind === 'catalog') {
        const catalog = await adapter.getUsageKeyCatalog!(row.site.url, row.account.accessToken, state.catalogScan?.page || 1);
        const local = await db.select().from(schema.accountTokens).where(eq(schema.accountTokens.accountId, row.account.id)).all();
        const items = catalog.items.map((key): UsageKeyCatalog => ({
          upstreamId: key.upstreamId!, name: key.name, group: key.tokenGroup || null,
          // Never link by name alone. Masked or ambiguous values stay unlinked.
          localTokenId: key.key && !key.key.includes('*') && local.filter((token: { token: string }) => token.token === key.key).length === 1
            ? local.find((token: { token: string }) => token.token === key.key)!.id : null,
        }));
        data = appendUsageCatalogPage(state, items, catalog.nextPage);
      } else if (kind === 'keys') {
        const ids = usageKeyBatch(state, catalogRecord, day, timeZone);
        const items = ids.length ? await adapter.getUsageDashboard!(row.site.url, row.account.accessToken, { kind, day, timeZone, apiKeyIds: ids }) as UsageKey[] : [];
        data = appendUsageKeyBatch(state, ids, items);
      } else {
        data = await adapter.getUsageDashboard!(row.site.url, row.account.accessToken, { kind, day, timeZone });
      }
    });
    if (data === null) { task.nextAt = Date.now(); return; }
    const fetchedAt = new Date().toISOString();
    if ((kind === 'stats' || kind === 'keys') && usageDay(new Date(fetchedAt), timeZone) !== day) {
      throw new Error('采集跨越统计日期边界，等待下一轮重新获取');
    }
    await storeUsageCollectedRecord({ accountId: row.account.id, kind, day, timeZone, fetchedAt, data: data! });
    task.lastSuccessAt = fetchedAt; task.failures = 0; delete task.error;
    if (kind === 'catalog') state.catalogCompleteAt = fetchedAt;
    delete state.authRefreshAttempted;
    if (!history) task.nextAt = nextUsageCollectionAt(Date.now(), usageTaskInterval(kind, row.policy), row.policy.jitterPercent);
    else state.pendingDays = state.pendingDays.filter((pending) => pending !== day);
  } catch (error) {
    if (kind === 'catalog') delete state.catalogScan;
    if (kind === 'keys') { delete state.keyScan; delete state.catalogCompleteAt; }
    if (state.authRefreshPending) {
      state.blocked = '登录凭证刷新失败，请更新凭证后恢复采集';
      state.authRefreshPending = false;
    }
    task.failures++;
    task.error = error instanceof UsageDashboardError ? error.message : '消费采集失败，请检查上游连接、凭证或响应格式';
    const status = error instanceof UsageDashboardError ? error.status : /HTTP (401|403|404|429)/.exec(String(error))?.[1];
    if (Number(status) === 404 || Number(status) === 405) { task.paused = true; task.error = `上游接口返回 HTTP ${status}，当前采集已暂停，请核对接口路径、请求方法及上游版本`; }
    else if (Number(status) === 403) { origin.blocked = '上游拒绝访问，采集已暂停'; state.blocked = origin.blocked; }
    else if (Number(status) === 401) {
      // Queue the managed singleflight as a separate spaced request.
      const auth = getSub2ApiAuthFromExtraConfig(row.account.extraConfig);
      if (auth?.refreshToken && !state.authRefreshAttempted && !state.blocked) state.authRefreshPending = true;
      else state.blocked = '登录凭证已失效，请更新凭证后恢复采集';
    }
    const delay = Math.min(6 * 3600_000, 5 * 60_000 * 2 ** Math.min(task.failures - 1, 6)) * (1 + Math.random() * 0.3);
    const retryAfter = error instanceof UsageDashboardError ? error.retryAfterMs : 0;
    origin.cooldownUntil = Date.now() + Math.max(delay, retryAfter);
    state.cooldownUntil = origin.cooldownUntil;
    task.nextAt = Math.max(task.nextAt, origin.cooldownUntil);
  } finally {
    origin.nextAt = Date.now() + (row.policy.gapMinSeconds + Math.random() * (row.policy.gapMaxSeconds - row.policy.gapMinSeconds)) * 1000;
    await storeUsageAccountState(row.account.id, state);
    await persistOrigins(origins);
  }
}

async function runPass(): Promise<void> {
  const config = await getUsageCollectionConfig(); const now = Date.now();
  const timeZone = config.timeZone || 'Asia/Shanghai'; const today = usageDay(new Date(now), timeZone);
  const origins = await readUsageSetting<Record<string, OriginState>>(ORIGINS_KEY) || {};
  const records = await listUsageCollectedRecords();
  const jobs: Array<() => Promise<void>> = []; const claimed = new Set<string>();
  const ordered = await Promise.all((await candidates(config)).map(async (row) => ({ row, state: await readUsageAccountState(row.account.id) })));
  const originHourlyBudgets = new Map<string, number>();
  for (const { row } of ordered) {
    if (row.reason || row.duplicateOf) continue;
    const current = originHourlyBudgets.get(row.origin);
    originHourlyBudgets.set(row.origin, current === undefined
      ? row.policy.originHourlyBudget
      : Math.min(current, row.policy.originHourlyBudget));
  }
  for (const { row } of ordered) {
    const budget = originHourlyBudgets.get(row.origin);
    if (budget !== undefined) row.policy.originHourlyBudget = budget;
  }
  ordered.sort((a, b) => {
    const latest = (state: UsageAccountState | null) => Math.max(0, ...Object.values(state?.tasks || {}).map((task) => Date.parse(task.lastAttemptAt || '') || 0));
    return latest(a.state) - latest(b.state);
  });
  for (const { row, state } of ordered) {
    if (row.reason || row.duplicateOf || !row.policy.enabled || claimed.has(row.origin)) continue;
    if (!state) { await storeUsageAccountState(row.account.id, initialState(now)); continue; }
    const origin = origins[row.origin] ||= { requestTimes: [], nextAt: 0, cooldownUntil: 0 };
    if (state.blocked || origin.blocked || state.cooldownUntil > now || origin.cooldownUntil > now || origin.nextAt > now) continue;
    if (recent(state.requestTimes, now).length >= row.policy.accountHourlyBudget || recent(origin.requestTimes, now).length >= row.policy.originHourlyBudget) continue;
    if (state.historyDay !== today) { state.historyDay = today; state.historyRequests = 0; }
    if (state.keyScan && (state.keyScan.day !== today || state.keyScan.timeZone !== timeZone)) delete state.keyScan;
    const catalog = records.filter((r) => r.accountId === row.account.id && r.kind === 'catalog' && r.timeZone === timeZone).sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt))[0];
    let kind = kinds.filter((key) => !state.tasks[key].paused && state.tasks[key].nextAt <= now
      && !(key === 'keys' && state.tasks.catalog.paused) && !(key === 'catalog' && state.keyScan))
      .sort((a, b) => state.tasks[a].nextAt - state.tasks[b].nextAt)[0];
    if (kind === 'keys' && needsUsageKeyCatalog(state, catalog)) kind = 'catalog';
    let day = today; let history = false;
    if (!kind && !state.tasks.models.paused && state.historyRequests < row.policy.historyDailyBudget) {
      const accountRecords = records.filter((r) => r.accountId === row.account.id && r.kind === 'models' && r.timeZone === timeZone);
      const wanted = [...state.pendingDays];
      for (let offset = 1; offset <= row.policy.historyDays; offset++) {
        const date = shiftUsageDay(today, -offset);
        const saved = accountRecords.find((r) => r.day === date);
        if (!saved || (offset <= 3 && now - Date.parse(saved.fetchedAt) > row.policy.correctionHours * 3600_000)) wanted.push(date);
      }
      const historicalDay = wanted.find((date) => date >= shiftUsageDay(today, -30) && date <= today);
      if (historicalDay) { kind = 'models'; day = historicalDay; history = true; }
    }
    if (!kind) continue;
    claimed.add(row.origin);
    jobs.push(() => collectOne(row, state, origins, kind, day, history, timeZone, catalog));
    if (jobs.length >= config.defaults.concurrency) break;
  }
  // Reservations for each origin have separate account states, but the shared
  // origin budget is written through one serial persistence chain.
  await Promise.all(jobs.map((job) => job()));
}

export function runUsageCollectionPass(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = serializeMutation(runPass).finally(() => { inFlight = null; });
  return inFlight;
}

export function updateUsageCollectionConfig(input: unknown): Promise<UsageCollectionConfig> {
  return serializeMutation(() => updateConfig(input));
}

export function queueUsageSync(input: { siteId?: number; start?: string; end?: string; resume?: boolean }): Promise<{ queued: number }> {
  return serializeMutation(() => queueSync(input));
}

export function startUsageCollectionScheduler(): void {
  if (timer) return;
  stopping = false;
  const tick = async () => {
    try { await runUsageCollectionPass(); } catch { console.warn('[Consumption] 后台采集调度失败，下轮重试'); }
    if (!stopping) timer = setTimeout(() => void tick(), 5000);
  };
  timer = setTimeout(() => void tick(), 5000);
}

export async function stopUsageCollectionScheduler(): Promise<void> {
  stopping = true; if (timer) clearTimeout(timer); timer = null;
  if (inFlight) await inFlight;
}

/** How one account's upstream figure for a settled day was obtained. */
export type SettleAccountStatus = 'settled' | 'in-day' | 'missing' | 'error' | 'unsupported';

export type SettleAccountResult = {
  accountId: number;
  siteId: number;
  siteName: string;
  status: SettleAccountStatus;
  amount: number | null;
  asOf: string | null;
  detail?: string;
};

// A failed settlement fetch must not be retried on every page load.
const settleFailureUntil = new Map<string, number>();
const SETTLE_FAILURE_COOLDOWN_MS = 10 * 60_000;
const SETTLE_CONCURRENCY = 3;

/**
 * Sum a `models` dataset. `null` means "the upstream returned no usable cost",
 * which stays unknown instead of becoming zero.
 */
function sumModelCost(data: UsageDataset): number | null {
  if (!Array.isArray(data)) return null;
  if (data.length === 0) return 0;
  let total = 0;
  let seen = false;
  for (const item of data as Array<{ actualCost?: number | null }>) {
    if (typeof item?.actualCost === 'number' && Number.isFinite(item.actualCost)) {
      total += item.actualCost;
      seen = true;
    }
  }
  return seen ? total : null;
}

/**
 * Make one closed day's upstream figure exact for every account.
 *
 * A `models` record collected *during* the day is missing everything that
 * happened between that fetch and midnight — measured at 0.5%–2.2% per site on
 * real data. Re-querying `start_date = end_date = day` after the day closed
 * returns a value that no longer changes (verified idempotent), so this is the
 * only way to turn a closed day into a settled figure.
 *
 * Accounts whose record was already collected after the day ended are left
 * alone: the stored value is already exact, and re-fetching would spend upstream
 * budget for nothing.
 */
export async function settleUsageDay(day: string, siteIds?: number[]): Promise<SettleAccountResult[]> {
  const config = await getUsageCollectionConfig();
  const timeZone = config.timeZone || 'Asia/Shanghai';
  const dayEndMs = zonedDayEndUtc(day, timeZone).getTime();
  const rows = (await candidates(config)).filter((row) => !siteIds?.length || siteIds.includes(row.site.id));

  const results: SettleAccountResult[] = [];
  for (let index = 0; index < rows.length; index += SETTLE_CONCURRENCY) {
    const chunk = rows.slice(index, index + SETTLE_CONCURRENCY);
    results.push(...await Promise.all(chunk.map((row) => settleOneAccount(row, day, timeZone, dayEndMs))));
  }
  return results;
}

async function settleOneAccount(
  row: Candidate,
  day: string,
  timeZone: string,
  dayEndMs: number,
): Promise<SettleAccountResult> {
  const base = { accountId: row.account.id, siteId: row.site.id, siteName: row.site.name };
  const adapter = getAdapter(row.site.platform);
  if (!adapter?.getUsageDashboard) return { ...base, status: 'unsupported', amount: null, asOf: null };

  const existing = await readUsageCollectedRecord({ accountId: row.account.id, kind: 'models', day, timeZone });
  const existingAmount = existing ? sumModelCost(existing.data) : null;
  const existingAt = existing ? Date.parse(existing.fetchedAt) : Number.NaN;
  const staleFallback: SettleAccountResult = {
    ...base, status: 'in-day', amount: existingAmount, asOf: existing?.fetchedAt ?? null,
  };

  // Already observed after the day closed: the stored figure is final.
  if (existing && Number.isFinite(existingAt) && existingAt >= dayEndMs) {
    return { ...base, status: 'settled', amount: existingAmount, asOf: existing.fetchedAt };
  }
  // Accounts we cannot collect from at all keep whatever was stored.
  if (row.reason) {
    return existing ? staleFallback : { ...base, status: 'unsupported', amount: null, asOf: null };
  }

  const key = `${row.account.id}:${day}`;
  if ((settleFailureUntil.get(key) ?? 0) > Date.now()) {
    return existing ? staleFallback : { ...base, status: 'error', amount: null, asOf: null };
  }

  try {
    const data = await withAccountProxyOverride(resolveProxyUrlFromExtraConfig(row.account.extraConfig), async () =>
      adapter.getUsageDashboard!(row.site.url, row.account.accessToken, { kind: 'models', day, timeZone }));
    const fetchedAt = new Date().toISOString();
    await storeUsageCollectedRecord({ accountId: row.account.id, kind: 'models', day, timeZone, fetchedAt, data });
    settleFailureUntil.delete(key);
    return { ...base, status: 'settled', amount: sumModelCost(data), asOf: fetchedAt };
  } catch (error) {
    settleFailureUntil.set(key, Date.now() + SETTLE_FAILURE_COOLDOWN_MS);
    return existing
      ? staleFallback
      : { ...base, status: 'error', amount: null, asOf: null, detail: error instanceof Error ? error.message : String(error) };
  }
}
