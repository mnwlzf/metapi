import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import Fastify from 'fastify';
import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from 'vitest';

vi.mock('dotenv/config', () => ({}));
const { pelican, rate, rebuild } = vi.hoisted(() => ({ pelican: vi.fn(), rate: vi.fn(), rebuild: vi.fn() }));
vi.mock('./intelligenceProbeClient.js', () => ({ runPelicanTest: pelican }));
vi.mock('./upstreamGroupRateResolver.js', () => ({ resolveUpstreamGroupRate: rate, requestUpstreamGroupRateWarmup: vi.fn() }));
vi.mock('./routeRefreshWorkflow.js', () => ({ rebuildRoutesBestEffort: rebuild }));
vi.mock('./siteApiEndpointService.js', () => ({ requireSiteApiBaseUrl: vi.fn(async () => 'https://upstream.example/custom') }));
vi.mock('./remoteUpstreamTester.js', () => ({ normalizeRemoteBaseUrl: vi.fn(async (url: string) => url) }));

type Db = typeof import('../db/index.js');
describe('intelligence probing lifecycle', () => {
  let db: Db['db']; let schema: Db['schema']; let close: Db['closeDbConnections'];
  let service: typeof import('./intelligenceProbeService.js');
  let tokens: typeof import('./accountTokenService.js');
  let dataDir: string;
  let sequence = 0;
  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'metapi-intelligence-'));
    vi.stubEnv('DATA_DIR', dataDir); vi.stubEnv('DB_TYPE', 'sqlite'); vi.stubEnv('DB_URL', join(dataDir, 'hub.db'));
    await import('../db/migrate.js');
    ({ db, schema, closeDbConnections: close } = await import('../db/index.js'));
    service = await import('./intelligenceProbeService.js');
    tokens = await import('./accountTokenService.js');
  });
  beforeEach(async () => {
    await service.__intelligenceProbeTestUtils.waitForIdle();
    await service.cancelIntelligenceTests();
    for (const table of [schema.intelligenceProbeLogs, schema.intelligenceProbeKeys, schema.siteApiEndpoints,
      schema.routeChannels, schema.tokenRoutes, schema.siteDisabledModels, schema.tokenModelAvailability,
      schema.modelAvailability, schema.accountTokens, schema.accounts, schema.sites, schema.settings]) await db.delete(table).run();
    pelican.mockReset(); rebuild.mockReset().mockResolvedValue(true);
    rate.mockReset().mockReturnValue({ known: true, rate: 0.3, source: 'catalog', groupKey: 'default' });
  });
  afterAll(async () => {
    await service?.__intelligenceProbeTestUtils.waitForIdle();
    await close?.(); vi.unstubAllEnvs();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });
  async function seed(direct = false) {
    const site = await db.insert(schema.sites).values({ name: 'supplier', platform: 'new-api', url: `https://iq-${++sequence}.example` }).returning().get();
    const account = await db.insert(schema.accounts).values({ siteId: site.id, username: 'owner', accessToken: direct ? '' : 'session',
      apiToken: direct ? 'sk-direct' : null, extraConfig: JSON.stringify({ credentialMode: direct ? 'apikey' : 'session' }) }).returning().get();
    const token = await db.insert(schema.accountTokens).values({ accountId: account.id, name: 'test-key', token: 'sk-test', enabled: true }).returning().get();
    await db.insert(schema.tokenModelAvailability).values({ tokenId: token.id, modelName: 'gpt-test', available: true, connectivity: true }).run();
    await db.insert(schema.modelAvailability).values({ accountId: account.id, modelName: 'gpt-test', available: true, connectivity: true }).run();
    return { site, account, token, id: `${direct ? 'account' : 'token'}:${direct ? account.id : token.id}` };
  }
  async function configure(extra: Record<string, unknown> = {}) {
    return service.saveIntelligenceSettings({ model: 'gpt-test', automatic: true, ...extra });
  }
  function verdict(quality: 'normal' | 'degraded' | 'unknown' | 'error') {
    return { quality, reason: quality, html: '<svg>pelican</svg>', resultJson: JSON.stringify({ assessment: { quality }, result: { html: '<svg>pelican</svg>' } }) };
  }
  async function run(id: string) {
    const response = await service.queueIntelligenceTests([id]);
    await service.__intelligenceProbeTestUtils.waitForIdle();
    return response;
  }
  it('ships in observation mode with scheduling and automatic selection off', async () => {
    const { id } = await seed();
    const overview = await service.getIntelligenceOverview();
    expect(overview.settings).toMatchObject({ scheduled: false, automatic: false, disableOnFailure: false, maxAttempts: 3 });
    expect(await run(id)).toMatchObject({ queued: 0 });
    expect(pelican).not.toHaveBeenCalled();
  });
  it('stores all three failures and a preview without disabling in observation mode', async () => {
    const { id, token } = await seed(); await configure();
    pelican.mockResolvedValue(verdict('degraded'));
    expect(await run(id)).toMatchObject({ queued: 1 });
    expect(pelican).toHaveBeenCalledTimes(3);
    expect(pelican.mock.calls[0][0]).toMatchObject({ baseUrl: 'https://upstream.example/custom/v1', model: 'gpt-test', apiKey: 'sk-test' });
    expect((await db.select().from(schema.accountTokens).where(eq(schema.accountTokens.id, token.id)).get())?.intelligenceBlocked).toBe(false);
    const list = await service.listIntelligenceLogs({});
    expect(list.total).toBe(3); expect(list.items[0].hasHtml).toBe(true);
    expect(list.items[0]).not.toHaveProperty('resultJson'); expect(list.items[0]).not.toHaveProperty('html');
    expect((await service.getIntelligenceLog(list.items[0].id))?.html).toBe('<svg>pelican</svg>');
  });
  it('quarantines the entire key after configured failures and recovers only after normal', async () => {
    const { id, token } = await seed(); await configure({ disableOnFailure: true, maxAttempts: 2 });
    pelican.mockResolvedValue(verdict('degraded')); await run(id);
    let row = await db.select().from(schema.accountTokens).where(eq(schema.accountTokens.id, token.id)).get();
    expect(row).toMatchObject({ enabled: true, intelligenceBlocked: true });
    expect(tokens.isUsableAccountToken(row)).toBe(false);
    // Neither disabling automatic selection nor repricing strands quarantine.
    await configure({ automatic: false, minRate: 10, disableOnFailure: false });
    pelican.mockResolvedValue(verdict('normal')); await run(id);
    row = await db.select().from(schema.accountTokens).where(eq(schema.accountTokens.id, token.id)).get();
    expect(row?.intelligenceBlocked).toBe(false); expect(row?.enabled).toBe(true);
    expect(rebuild).toHaveBeenCalledTimes(2);
  });
  it('ends a round at the first normal and never disables after a partial failure', async () => {
    const { id } = await seed(); await configure({ disableOnFailure: true });
    pelican.mockResolvedValueOnce(verdict('degraded')).mockResolvedValueOnce(verdict('normal'));
    await run(id); expect(pelican).toHaveBeenCalledTimes(2);
    expect((await service.getIntelligenceOverview()).targets[0].blocked).toBe(false);
  });
  it.each(['unknown', 'error'] as const)('leaves quarantine unchanged on %s and does not retry', async (quality) => {
    const { id, token } = await seed(); await configure({ disableOnFailure: true });
    await db.update(schema.accountTokens).set({ intelligenceBlocked: true }).where(eq(schema.accountTokens.id, token.id)).run();
    pelican.mockResolvedValue(verdict(quality)); await run(id);
    expect(pelican).toHaveBeenCalledTimes(1); expect((await service.getIntelligenceOverview()).targets[0].blocked).toBe(true);
  });
  it('does not probe disabled keys or allow an in-flight normal result to restore them', async () => {
    const { id, token } = await seed(); await configure({ disableOnFailure: true });
    await db.update(schema.accountTokens).set({ intelligenceBlocked: true }).where(eq(schema.accountTokens.id, token.id)).run();
    pelican.mockImplementation(async () => {
      await db.update(schema.accountTokens).set({ enabled: false, manualDisabled: true }).where(eq(schema.accountTokens.id, token.id)).run();
      return verdict('normal');
    });
    await run(id);
    expect((await service.getIntelligenceOverview()).targets[0]).toMatchObject({ manualDisabled: true, blocked: true, eligible: false });
    expect(await run(id)).toMatchObject({ queued: 0 }); expect(pelican).toHaveBeenCalledTimes(1);
  });
  it('preserves manual-disable intent and quarantine across exact and masked upstream synchronization', async () => {
    const { token, account } = await seed();
    await db.update(schema.accountTokens).set({ enabled: false, manualDisabled: true, intelligenceBlocked: true }).where(eq(schema.accountTokens.id, token.id)).run();
    for (const key of ['sk-test', 'sk-t***st']) {
      await tokens.syncTokensFromUpstream(account.id, [{ name: 'test-key', key, enabled: true }], { prune: false });
      const row = await db.select().from(schema.accountTokens).where(eq(schema.accountTokens.id, token.id)).get();
      expect(row).toMatchObject({ enabled: false, manualDisabled: true, intelligenceBlocked: true });
    }
  });
  it('applies one-sided inclusive rate bounds, rejects inverted bounds and skips unknown rates', async () => {
    await seed();
    await configure({ minRate: 0.3 }); expect((await service.getIntelligenceOverview()).targets[0].eligible).toBe(true);
    await configure({ maxRate: 0.3 }); expect((await service.getIntelligenceOverview()).targets[0].eligible).toBe(true);
    await configure({ maxRate: 0.2 }); expect((await service.getIntelligenceOverview()).targets[0].eligible).toBe(false);
    await expect(configure({ minRate: 1, maxRate: 0.2 })).rejects.toThrow();
    rate.mockReturnValue({ known: false, rate: null, source: null, groupKey: 'default' });
    await configure(); expect((await service.getIntelligenceOverview()).targets[0].eligible).toBe(false);
  });
  it('uses only the key model catalog and respects force/exclude overrides', async () => {
    const { id, account } = await seed(); await configure({ model: 'gpt-other' });
    await db.insert(schema.modelAvailability).values({ accountId: account.id, modelName: 'account-only', available: true }).run();
    expect((await service.getIntelligenceOverview()).targets[0].models).toEqual(['gpt-test']);
    await expect(service.saveIntelligenceKey(id, { mode: 'force', model: 'account-only' })).rejects.toThrow();
    await service.saveIntelligenceKey(id, { mode: 'force', model: 'gpt-test' });
    expect((await service.getIntelligenceOverview()).targets[0].eligible).toBe(true);
    await service.saveIntelligenceKey(id, { mode: 'exclude', model: 'gpt-test' });
    expect((await service.getIntelligenceOverview()).targets[0].eligible).toBe(false);
  });
  it('schedules due keys using site intervals and avoids overlapping runs', async () => {
    const { id, site } = await seed();
    await configure({ scheduled: true, sites: { [site.id]: { intervalHours: 6 } } });
    pelican.mockImplementation(async () => {
      expect((await service.queueIntelligenceTests([id])).queued).toBe(0);
      return verdict('normal');
    });
    await service.intelligenceSchedulerTick(); await service.__intelligenceProbeTestUtils.waitForIdle();
    await service.intelligenceSchedulerTick(); await service.__intelligenceProbeTestUtils.waitForIdle();
    expect(pelican).toHaveBeenCalledTimes(1);
    expect((await service.getIntelligenceOverview()).targets[0].intervalHours).toBe(6);
    await db.update(schema.intelligenceProbeKeys).set({ lastRunAt: new Date(Date.now() - 7 * 3600_000).toISOString() }).where(eq(schema.intelligenceProbeKeys.id, id)).run();
    await service.intelligenceSchedulerTick(); await service.__intelligenceProbeTestUtils.waitForIdle();
    expect(pelican).toHaveBeenCalledTimes(2);
  });
  it('quarantines and recovers a directly imported API Key without touching manual status', async () => {
    const { id, account } = await seed(true); await configure({ disableOnFailure: true, maxAttempts: 1 });
    pelican.mockResolvedValue(verdict('degraded')); await run(id);
    expect((await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get())).toMatchObject({ intelligenceBlocked: true, status: 'active' });
    pelican.mockResolvedValue(verdict('normal')); await run(id);
    expect((await db.select().from(schema.accounts).where(eq(schema.accounts.id, account.id)).get())?.intelligenceBlocked).toBe(false);
  });
  it('hides and deletes expired artworks without clearing quarantine', async () => {
    const { id, token } = await seed(); await configure({ disableOnFailure: true, maxAttempts: 1 });
    pelican.mockResolvedValue(verdict('degraded')); await run(id);
    const logs = await service.listIntelligenceLogs({});
    await db.update(schema.intelligenceProbeLogs).set({ expiresAt: new Date(Date.now() - 1).toISOString() }).run();
    await db.update(schema.intelligenceProbeKeys).set({ lastRunAt: new Date(Date.now() - 8 * 86400_000).toISOString() }).run();
    expect(await service.getIntelligenceLog(logs.items[0].id)).toBeNull();
    expect((await service.listIntelligenceLogs({})).total).toBe(0);
    expect((await service.getIntelligenceOverview()).targets[0]).toMatchObject({ lastQuality: null, lastReason: null, lastModel: null });
    await service.cleanupIntelligenceLogs();
    expect(await db.select().from(schema.intelligenceProbeLogs).all()).toHaveLength(0);
    expect((await db.select().from(schema.intelligenceProbeKeys).all())[0].lastReason).toBeNull();
    expect((await db.select().from(schema.accountTokens).where(eq(schema.accountTokens.id, token.id)).get())?.intelligenceBlocked).toBe(true);
  });
  it('keeps secrets off the management surface and rejects invalid route inputs', async () => {
    await seed(); await configure();
    const app = Fastify();
    const { intelligenceProbeRoutes } = await import('../routes/api/intelligenceProbe.js');
    await app.register(intelligenceProbeRoutes);
    const response = await app.inject({ method: 'GET', url: '/api/intelligence-probe' });
    expect(response.statusCode).toBe(200); expect(response.body).not.toContain('"secret"');
    expect(response.body).not.toContain('"accessToken"'); expect(response.body).not.toContain('"apiToken"');
    expect((await app.inject({ method: 'PUT', url: '/api/intelligence-probe/settings', payload: { maxAttempts: 0 } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/intelligence-probe/run', payload: { keyIds: ['invalid'] } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/intelligence-probe/logs?page=-1' })).statusCode).toBe(400);
    await app.close();
  });

  it('preserves key policies and quarantine through a backup roundtrip', async () => {
    const { id, token } = await seed();
    await configure();
    await service.saveIntelligenceKey(id, { mode: 'force', model: 'gpt-test' });
    await db.update(schema.accountTokens).set({ intelligenceBlocked: true, enabled: false, manualDisabled: true })
      .where(eq(schema.accountTokens.id, token.id)).run();
    const backup = await import('./backupService.js');
    const exported = await backup.exportBackup('all');
    await backup.importBackup(exported as unknown as Record<string, unknown>);
    expect((await service.getIntelligenceOverview()).targets[0]).toMatchObject({
      id, blocked: true, manualDisabled: true, policy: { mode: 'force', model: 'gpt-test' },
    });
  });

  it('roundtrips artwork without extending retention and rejects expired backup results', async () => {
    const { id } = await seed(); await configure();
    pelican.mockResolvedValue(verdict('normal')); await run(id);
    const log = (await db.select().from(schema.intelligenceProbeLogs).all())[0];
    const backup = await import('./backupService.js');
    const exported = await backup.exportBackup('all');
    if (!('accounts' in exported)) throw new Error('missing accounts section');
    expect(exported.accounts.intelligenceProbeLogs?.[0].resultJson).toContain('<svg>pelican</svg>');
    await db.delete(schema.intelligenceProbeLogs).run();
    await backup.importBackup(exported as unknown as Record<string, unknown>);
    expect((await service.getIntelligenceLog(log.id))?.expiresAt).toBe(log.expiresAt);
    expect((await service.getIntelligenceLog(log.id))?.html).toBe('<svg>pelican</svg>');
    // A snapshot claiming a fresh expiry cannot revive an eight-day-old work.
    exported.accounts.intelligenceProbeLogs![0].startedAt = new Date(Date.now() - 8 * 86400_000).toISOString();
    exported.accounts.intelligenceProbeLogs![0].expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString();
    await db.delete(schema.intelligenceProbeLogs).run();
    await backup.importBackup(exported as unknown as Record<string, unknown>);
    expect(await service.getIntelligenceLog(log.id)).toBeNull();
  });
});
