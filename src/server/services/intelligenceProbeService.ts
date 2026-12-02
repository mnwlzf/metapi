import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, lte, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { upsertSetting } from '../db/upsertSetting.js';
import {
  intelligenceSettingsSchema, intelligenceKeySchema, INTELLIGENCE_RETENTION_MS,
  type IntelligenceSettings, type IntelligenceTarget, type IntelligenceQuality,
} from '../contracts/intelligenceProbe.js';
import { hasOauthProvider, requiresManagedAccountTokens, supportsDirectAccountRoutingConnection } from './accountExtraConfig.js';
import { isReadyAccountToken, isMaskedTokenValue, maskToken, repairDefaultToken } from './accountTokenService.js';
import { resolveUpstreamGroupRate, requestUpstreamGroupRateWarmup } from './upstreamGroupRateResolver.js';
import { requireSiteApiBaseUrl } from './siteApiEndpointService.js';
import { invalidateTokenRouterCache } from './tokenRouterRouteCache.js';
import { rebuildRoutesBestEffort } from './routeRefreshWorkflow.js';
import { runPelicanTest } from './intelligenceProbeClient.js';
import { resolveVersionedModelsUrl } from './platforms/standardApiProvider.js';
import { normalizeRemoteBaseUrl } from './remoteUpstreamTester.js';

const SETTING_KEY = 'intelligence_probe_settings';
type State = typeof schema.intelligenceProbeKeys.$inferSelect;
type Credential = {
  id: string; site: typeof schema.sites.$inferSelect; account: typeof schema.accounts.$inferSelect;
  token: typeof schema.accountTokens.$inferSelect | null; secret: string; models: string[]; state: State | null;
};
const queue = new Map<string, 'manual' | 'scheduled'>();
const active = new Map<string, AbortController>();
const activeTriggers = new Map<string, 'manual' | 'scheduled'>();
let worker: Promise<void> | null = null;
let scheduler: ReturnType<typeof setInterval> | null = null;
let sweeping = false;
let stopped = false;

export async function getIntelligenceSettings(): Promise<IntelligenceSettings> {
  const row = await db.select().from(schema.settings).where(eq(schema.settings.key, SETTING_KEY)).get();
  if (!row) return intelligenceSettingsSchema.parse({});
  // Invalid persisted settings must never silently enable traffic or quarantine.
  try { return intelligenceSettingsSchema.parse(JSON.parse(row.value)); }
  catch { return intelligenceSettingsSchema.parse({}); }
}

export async function saveIntelligenceSettings(value: unknown) {
  const settings = intelligenceSettingsSchema.parse(value);
  await upsertSetting(SETTING_KEY, settings);
  cancelInvalidRuns();
  return settings;
}

function uniqueModels(rows: Array<{ modelName: string }>) {
  return [...new Set(rows.map((row) => row.modelName).filter(Boolean))].sort();
}

async function loadCredentials(): Promise<Credential[]> {
  const [accounts, tokens, models, tokenModels, stateRows] = await Promise.all([
    db.select().from(schema.accounts).innerJoin(schema.sites, eq(schema.accounts.siteId, schema.sites.id)).all(),
    db.select().from(schema.accountTokens).all(),
    db.select({ accountId: schema.modelAvailability.accountId, modelName: schema.modelAvailability.modelName }).from(schema.modelAvailability).all(),
    db.select({ tokenId: schema.tokenModelAvailability.tokenId, modelName: schema.tokenModelAvailability.modelName }).from(schema.tokenModelAvailability).all(),
    db.select().from(schema.intelligenceProbeKeys).all(),
  ]);
  // `db.select()` resolves to `any` on the dialect union, and `any ?? null`
  // widens to `{} | null`, which is not a `State | null`. Type the rows here.
  const stateMap = new Map<string, State>((stateRows as State[]).map((row) => [row.id, row]));
  const output: Credential[] = [];
  for (const { accounts: account, sites: site } of accounts) {
    // OAuth/session credentials cannot be handed to a public bearer-key test.
    if (hasOauthProvider(account)) continue;
    if (requiresManagedAccountTokens(account)) {
      for (const token of tokens.filter((row) => row.accountId === account.id)) {
        const id = `token:${token.id}`;
        output.push({ id, account, site, token, secret: token.token.trim(), state: stateMap.get(id) ?? null,
          models: uniqueModels(tokenModels.filter((row) => row.tokenId === token.id)) });
      }
    } else if (supportsDirectAccountRoutingConnection(account)) {
      const id = `account:${account.id}`;
      output.push({ id, account, site, token: null, secret: (account.apiToken || '').trim(), state: stateMap.get(id) ?? null,
        models: uniqueModels(models.filter((row) => row.accountId === account.id)) });
    }
  }
  return output;
}

function describe(credential: Credential, settings: IntelligenceSettings): IntelligenceTarget {
  const { id, site, account, token, state, secret, models } = credential;
  const policy = { mode: (state?.mode || 'auto') as 'auto' | 'force' | 'exclude', model: state?.model ?? null };
  const model = policy.model || settings.model;
  const intervalHours = settings.sites[String(site.id)]?.intervalHours ?? settings.intervalHours;
  const manualDisabled = account.status !== 'active' || site.status !== 'active'
    || (token !== null && (token.enabled !== true || token.manualDisabled));
  const blocked = token ? token.intelligenceBlocked : account.intelligenceBlocked;
  const resolution = resolveUpstreamGroupRate({ site, account, token, modelName: model });
  let reason = '';
  if (manualDisabled) reason = '手动禁用或站点／账号不可用，不参与检测';
  else if (!secret || isMaskedTokenValue(secret) || (token && !isReadyAccountToken(token))) reason = 'Key 未就绪';
  else if (policy.mode === 'exclude') reason = '已指定不检测';
  else if (!model) reason = '请指定检测模型';
  else if (!models.includes(model)) reason = '指定模型不在该 Key 已存储的模型列表中';
  else if (policy.mode !== 'force' && !blocked) {
    if (!settings.automatic) reason = '未开启倍率自动筛选';
    else if (!resolution.known) reason = '倍率未知，跳过自动筛选';
    else if ((settings.minRate !== null && resolution.rate < settings.minRate - 1e-9)
      || (settings.maxRate !== null && resolution.rate > settings.maxRate + 1e-9)) reason = '倍率不在自动检测范围内';
  }
  if (!resolution.known && !manualDisabled) requestUpstreamGroupRateWarmup({ site, account, token, modelName: model });
  const lastRunAt = state?.lastRunAt ?? null;
  const resultRetained = lastRunAt !== null && Date.parse(lastRunAt) + INTELLIGENCE_RETENTION_MS > Date.now();
  return { id, siteId: site.id, siteName: site.name, accountId: account.id, tokenId: token?.id ?? null,
    keyName: token?.name || account.username || '账号 API Key', keyMasked: maskToken(secret), group: token?.tokenGroup ?? null,
    rate: resolution.rate, models, model, policy, intervalHours, manualDisabled, blocked, eligible: !reason,
    reason: reason || (blocked ? '降智禁用中，继续复测等待通过' : '允许检测'),
    lastRunAt, nextRunAt: !reason && settings.scheduled
      ? new Date(lastRunAt ? Date.parse(lastRunAt) + intervalHours * 3600_000 : Date.now()).toISOString() : null,
    lastQuality: resultRetained ? state?.lastQuality ?? null : null,
    lastReason: resultRetained ? state?.lastReason ?? null : null,
    lastModel: resultRetained ? state?.lastModel ?? null : null,
    running: active.has(id), queued: queue.has(id) };
}

export async function getIntelligenceOverview() {
  const settings = await getIntelligenceSettings();
  const credentials = await loadCredentials();
  const sites = await db.select({ id: schema.sites.id, name: schema.sites.name }).from(schema.sites).all();
  return { settings, sites, targets: credentials.map((credential) => describe(credential, settings)) };
}

async function ensureState(credential: Credential) {
  if (credential.state) return;
  try {
    await db.insert(schema.intelligenceProbeKeys).values({ id: credential.id, accountId: credential.account.id,
      tokenId: credential.token?.id ?? null }).run();
  } catch (error) {
    const existing = await db.select().from(schema.intelligenceProbeKeys).where(eq(schema.intelligenceProbeKeys.id, credential.id)).get();
    if (!existing) throw error;
  }
  credential.state = await db.select().from(schema.intelligenceProbeKeys).where(eq(schema.intelligenceProbeKeys.id, credential.id)).get() ?? null;
}

export async function saveIntelligenceKey(id: string, value: unknown) {
  const policy = intelligenceKeySchema.parse(value);
  const credential = (await loadCredentials()).find((item) => item.id === id);
  if (!credential) throw new Error('Key 不存在');
  if (policy.model && !credential.models.includes(policy.model)) throw new Error('请选择该 Key 已存储的模型');
  await ensureState(credential);
  await db.update(schema.intelligenceProbeKeys).set({ mode: policy.mode, model: policy.model || null })
    .where(eq(schema.intelligenceProbeKeys.id, id)).run();
  active.get(id)?.abort();
  if (policy.mode === 'exclude') queue.delete(id);
  return { success: true };
}

async function currentEligible(id: string) {
  const settings = await getIntelligenceSettings();
  const credential = (await loadCredentials()).find((item) => item.id === id);
  return credential ? { credential, settings, target: describe(credential, settings) } : null;
}

function cancelInvalidRuns() {
  void (async () => {
    for (const [id, controller] of active) {
      const current = await currentEligible(id);
      if (!current?.target.eligible || (!current.settings.scheduled && activeTriggers.get(id) === 'scheduled')) controller.abort();
    }
  })().catch((error) => console.error('[intelligence-probe] cancellation check failed', error));
}

async function applyVerdict(credential: Credential, quality: IntelligenceQuality, settings: IntelligenceSettings, signal: AbortSignal) {
  if (signal.aborted || (quality !== 'normal' && quality !== 'degraded')) return;
  const current = await currentEligible(credential.id);
  if (!current?.target.eligible || current.credential.secret !== credential.secret
    || current.target.model !== (credential.state?.model || settings.model)) return;
  // Turning enforcement off during a run takes effect immediately. Turning it
  // on never retroactively applies yesterday's observation-only failures.
  if (quality === 'degraded' && (!settings.disableOnFailure || !current.settings.disableOnFailure)) return;
  const blocked = quality === 'degraded';
  if (current.target.blocked === blocked) return;
  if (credential.token) {
    await db.update(schema.accountTokens).set({ intelligenceBlocked: blocked })
      .where(and(eq(schema.accountTokens.id, credential.token.id), eq(schema.accountTokens.enabled, true), eq(schema.accountTokens.manualDisabled, false),
        eq(schema.accountTokens.updatedAt, current.credential.token!.updatedAt ?? ''))).run();
  } else {
    await db.update(schema.accounts).set({ intelligenceBlocked: blocked })
      .where(and(eq(schema.accounts.id, credential.account.id), eq(schema.accounts.status, 'active'),
        eq(schema.accounts.updatedAt, current.credential.account.updatedAt ?? ''))).run();
  }
  if (credential.token) await repairDefaultToken(credential.account.id);
  invalidateTokenRouterCache();
  await rebuildRoutesBestEffort();
}

async function executeKey(id: string, trigger: 'manual' | 'scheduled', controller: AbortController) {
  const current = await currentEligible(id);
  if (!current?.target.eligible || (trigger === 'scheduled' && !current.settings.scheduled)) return;
  const { credential, settings, target } = current;
  await ensureState(credential);
  const runId = randomUUID();
  await db.update(schema.intelligenceProbeKeys).set({ lastRunAt: new Date().toISOString(), lastRunId: runId })
    .where(eq(schema.intelligenceProbeKeys.id, id)).run();
  let finalQuality: IntelligenceQuality = 'unknown';
  let finalReason = '';
  let degradedCount = 0;
  for (let attempt = 1; attempt <= settings.maxAttempts && !controller.signal.aborted; attempt++) {
    const live = await currentEligible(id);
    if (!live?.target.eligible || live.credential.secret !== credential.secret || live.target.model !== target.model
      || (trigger === 'scheduled' && !live.settings.scheduled)) break;
    const logId = randomUUID();
    const startedAt = new Date().toISOString();
    await db.insert(schema.intelligenceProbeLogs).values({
      id: logId, runId, keyId: id, siteName: target.siteName, keyName: target.keyName,
      siteId: target.siteId, accountId: target.accountId, tokenId: target.tokenId,
      model: target.model, rate: live.target.rate, attempt, status: 'running', startedAt,
      expiresAt: new Date(Date.now() + INTELLIGENCE_RETENTION_MS).toISOString(),
    }).run();
    try {
      const rawBaseUrl = resolveVersionedModelsUrl(await requireSiteApiBaseUrl(credential.site)).replace(/\/models$/, '');
      // The external detector performs this request from its infrastructure.
      // Refuse a private/reserved destination here so configuring a local site
      // cannot turn the detector into a third-party SSRF relay.
      const baseUrl = await normalizeRemoteBaseUrl(rawBaseUrl);
      if (new URL(baseUrl).protocol !== 'https:') throw new Error('满血检测要求上游使用公网 HTTPS 地址');
      const result = await runPelicanTest({ baseUrl, apiKey: credential.secret, model: target.model,
        reasoningEffort: settings.reasoningEffort, idempotencyKey: logId, signal: controller.signal });
      finalQuality = result.quality;
      finalReason = result.reason;
      await db.update(schema.intelligenceProbeLogs).set({ status: finalQuality, reason: finalReason,
        hasHtml: !!result.html, resultJson: result.resultJson, finishedAt: new Date().toISOString() })
        .where(eq(schema.intelligenceProbeLogs.id, logId)).run();
    } catch (error) {
      finalQuality = 'error';
      finalReason = controller.signal.aborted ? '检测已取消或配置已变更' : (error instanceof Error ? error.message : '检测失败');
      finalReason = finalReason.split(credential.secret).join('[redacted]');
      await db.update(schema.intelligenceProbeLogs).set({ status: 'error', reason: finalReason,
        finishedAt: new Date().toISOString() }).where(eq(schema.intelligenceProbeLogs.id, logId)).run();
    }
    if (finalQuality === 'degraded') degradedCount++;
    // Only explicit degraded verdicts consume further quality attempts. An
    // error/unknown ends the round without changing existing quarantine.
    if (finalQuality !== 'degraded') break;
  }
  await db.update(schema.intelligenceProbeKeys).set({ lastQuality: finalQuality, lastReason: finalReason,
    lastModel: target.model }).where(eq(schema.intelligenceProbeKeys.id, id)).run();
  if (finalQuality === 'normal' || degradedCount === settings.maxAttempts) {
    await applyVerdict(credential, finalQuality, settings, controller.signal);
  }
}

function startWorker() {
  if (worker || stopped) return;
  worker = (async () => {
    while (queue.size && !stopped) {
      const [id, trigger] = queue.entries().next().value!;
      queue.delete(id);
      const controller = new AbortController();
      active.set(id, controller);
      activeTriggers.set(id, trigger);
      try { await executeKey(id, trigger, controller); }
      catch (error) { console.error('[intelligence-probe] run failed', error instanceof Error ? error.message : 'unknown error'); }
      finally { active.delete(id); activeTriggers.delete(id); }
    }
  })().finally(() => { worker = null; if (queue.size && !stopped) startWorker(); });
}

export async function queueIntelligenceTests(keyIds?: string[]) {
  if (stopped) throw new Error('检测服务正在关闭');
  const { targets } = await getIntelligenceOverview();
  const ids = keyIds ? new Set(keyIds) : null;
  const selected = targets.filter((target) => (!ids || ids.has(target.id)) && target.eligible);
  let queued = 0;
  for (const target of selected) {
    if (active.has(target.id) || queue.has(target.id) || queue.size >= 1000) continue;
    queue.set(target.id, 'manual');
    queued++;
  }
  startWorker();
  return { queued, skipped: (keyIds?.length ?? targets.length) - queued };
}

export async function cancelIntelligenceTests() {
  queue.clear();
  for (const controller of active.values()) controller.abort();
  return { success: true };
}

export async function cleanupIntelligenceLogs() {
  await db.delete(schema.intelligenceProbeLogs).where(lte(schema.intelligenceProbeLogs.expiresAt, new Date().toISOString())).run();
  await db.update(schema.intelligenceProbeKeys).set({ lastQuality: null, lastReason: null, lastModel: null, lastRunId: null })
    .where(lte(schema.intelligenceProbeKeys.lastRunAt, new Date(Date.now() - INTELLIGENCE_RETENTION_MS).toISOString())).run();
}

export async function intelligenceSchedulerTick() {
  if (sweeping || stopped) return;
  sweeping = true;
  try {
    await cleanupIntelligenceLogs();
    const { settings, targets } = await getIntelligenceOverview();
    for (const target of targets) {
      if ((!target.eligible || (!settings.scheduled && activeTriggers.get(target.id) === 'scheduled')) && active.has(target.id)) active.get(target.id)?.abort();
    }
    if (!settings.scheduled) return;
    const due = targets.filter((target) => target.eligible && !target.running && !target.queued
      && (!target.lastRunAt || Date.now() >= Date.parse(target.lastRunAt) + target.intervalHours * 3600_000))
      .sort((a, b) => (a.lastRunAt || '').localeCompare(b.lastRunAt || ''));
    for (const target of due) {
      if (queue.size >= 1000) break;
      queue.set(target.id, 'scheduled');
    }
    startWorker();
  } finally { sweeping = false; }
}

export async function startIntelligenceProbeScheduler() {
  if (scheduler) return;
  stopped = false;
  const migrated = await db.select().from(schema.settings).where(eq(schema.settings.key, 'intelligence_manual_disable_migrated')).get();
  if (!migrated) {
    // A one-time data migration for pre-feature keys on all three dialects.
    // Existing ready-but-disabled rows are conservatively treated as manual.
    await db.update(schema.accountTokens).set({ manualDisabled: true }).where(and(
      eq(schema.accountTokens.enabled, false), eq(schema.accountTokens.valueStatus, 'ready'),
    )).run();
    await upsertSetting('intelligence_manual_disable_migrated', true);
  }
  // No reposting orphaned tasks after restart: they may already have incurred
  // upstream charges. A later scheduled round is a new test.
  await db.update(schema.intelligenceProbeLogs).set({ status: 'error', reason: '服务重启，检测已中断',
    finishedAt: new Date().toISOString() }).where(eq(schema.intelligenceProbeLogs.status, 'running')).run();
  scheduler = setInterval(() => {
    void intelligenceSchedulerTick().catch((error) => console.error('[intelligence-probe] scheduler failed', error));
  }, 30_000);
  scheduler.unref?.();
  await intelligenceSchedulerTick();
}

export async function stopIntelligenceProbeScheduler() {
  stopped = true;
  if (scheduler) clearInterval(scheduler);
  scheduler = null;
  await cancelIntelligenceTests();
  await worker;
}

export async function listIntelligenceLogs(input: { page?: number; pageSize?: number; keyId?: string; status?: string; siteId?: number }) {
  const page = Math.max(1, input.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 20));
  const conditions = [gt(schema.intelligenceProbeLogs.expiresAt, new Date().toISOString())];
  if (input.keyId) conditions.push(eq(schema.intelligenceProbeLogs.keyId, input.keyId));
  if (input.siteId) conditions.push(eq(schema.intelligenceProbeLogs.siteId, input.siteId));
  if (input.status) conditions.push(eq(schema.intelligenceProbeLogs.status, input.status));
  const columns = schema.intelligenceProbeLogs;
  // Explicit projection keeps multi-megabyte artworks out of list responses.
  const fields = { id: columns.id, runId: columns.runId, keyId: columns.keyId, siteName: columns.siteName,
    keyName: columns.keyName, siteId: columns.siteId, accountId: columns.accountId, tokenId: columns.tokenId,
    model: columns.model, rate: columns.rate, attempt: columns.attempt, status: columns.status, reason: columns.reason,
    startedAt: columns.startedAt, finishedAt: columns.finishedAt, expiresAt: columns.expiresAt,
    hasHtml: columns.hasHtml };
  const [items, count] = await Promise.all([
    db.select(fields).from(schema.intelligenceProbeLogs).where(and(...conditions))
      .orderBy(desc(schema.intelligenceProbeLogs.startedAt), desc(schema.intelligenceProbeLogs.id)).limit(pageSize).offset((page - 1) * pageSize).all(),
    db.select({ total: sql<number>`count(*)` }).from(schema.intelligenceProbeLogs).where(and(...conditions)).get(),
  ]);
  return { items, total: Number(count?.total ?? 0), page, pageSize };
}

export async function getIntelligenceLog(id: string) {
  const row = await db.select().from(schema.intelligenceProbeLogs).where(and(eq(schema.intelligenceProbeLogs.id, id),
    gt(schema.intelligenceProbeLogs.expiresAt, new Date().toISOString()))).get();
  if (!row) return null;
  let html: string | null = null;
  try {
    const result: unknown = JSON.parse(row.resultJson || '{}')?.result?.html;
    if (typeof result === 'string') html = result;
  } catch { /* Preserve the assessment if an old result payload is malformed. */ }
  return { ...row, html };
}

export const __intelligenceProbeTestUtils = {
  async waitForIdle() { while (worker) await worker; },
};
