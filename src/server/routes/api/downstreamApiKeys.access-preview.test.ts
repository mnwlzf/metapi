import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type DbModule = typeof import('../../db/index.js');
type RouterModule = typeof import('../../services/tokenRouter.js');

/**
 * The editor preview exists so an operator can see, before saving, which models
 * a downstream key can actually reach — the four allow-lists are AND-ed at
 * request time and any miss silently drops a model. These tests pin the same
 * verdicts the router would give (policy-level reachability, not transient
 * runtime state).
 */
describe('downstream key access preview', { timeout: 30_000 }, () => {
  let app: FastifyInstance;
  let db: DbModule['db'];
  let schema: DbModule['schema'];
  let invalidateTokenRouterCache: RouterModule['invalidateTokenRouterCache'];
  let dataDir = '';

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'metapi-access-preview-'));
    process.env.DATA_DIR = dataDir;

    await import('../../db/migrate.js');
    const dbModule = await import('../../db/index.js');
    const routesModule = await import('./downstreamApiKeys.js');
    const tokenRouterModule = await import('../../services/tokenRouter.js');
    db = dbModule.db;
    schema = dbModule.schema;
    invalidateTokenRouterCache = tokenRouterModule.invalidateTokenRouterCache;

    app = Fastify();
    await app.register(routesModule.downstreamApiKeysRoutes);
  });

  beforeEach(async () => {
    await db.delete(schema.routeChannels).run();
    await db.delete(schema.tokenRoutes).run();
    await db.delete(schema.accountTokens).run();
    await db.delete(schema.accounts).run();
    await db.delete(schema.sites).run();
    invalidateTokenRouterCache();
  });

  afterAll(async () => {
    invalidateTokenRouterCache();
    await app.close();
    delete process.env.DATA_DIR;
  });

  async function seedCredential(name: string) {
    const site = await db.insert(schema.sites).values({
      name: `site-${name}`,
      url: `https://${name}.example.com`,
      platform: 'new-api',
      status: 'active',
    }).returning().get();

    const account = await db.insert(schema.accounts).values({
      siteId: site.id,
      username: `user-${name}`,
      accessToken: `access-${name}`,
      status: 'active',
    }).returning().get();

    const token = await db.insert(schema.accountTokens).values({
      accountId: account.id,
      name: `key-${name}`,
      token: `sk-${name}-token`,
      valueStatus: 'ready',
      enabled: true,
      isDefault: true,
    }).returning().get();

    return { site, account, token };
  }

  async function seedChannel(credential: { account: { id: number }; token: { id: number } }, modelPattern: string) {
    let route = await db.select().from(schema.tokenRoutes).all()
      .then((rows) => rows.find((row: any) => row.modelPattern === modelPattern));
    if (!route) {
      route = await db.insert(schema.tokenRoutes).values({
        modelPattern,
        enabled: true,
      }).returning().get();
    }
    await db.insert(schema.routeChannels).values({
      routeId: route.id,
      accountId: credential.account.id,
      tokenId: credential.token.id,
      sourceModel: modelPattern,
      priority: 0,
      weight: 10,
      enabled: true,
    }).returning().get();
    invalidateTokenRouterCache();
  }

  async function preview(payload: Record<string, unknown>) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/downstream-keys/access-preview',
      payload,
    });
    expect(response.statusCode).toBe(200);
    return response.json() as {
      success: boolean;
      summary: { modelsTotal: number; reachable: number; blocked: number; reasons: Array<{ code: string; count: number }> };
      models: Array<{
        model: string;
        reachable: boolean;
        channels: number;
        reasons: Array<{ code: string; count: number }>;
      }>;
    };
  }

  it('reports every routed model as reachable when no allow-list is set', async () => {
    const alpha = await seedCredential('alpha');
    await seedChannel(alpha, 'gpt-5.2');
    await seedChannel(alpha, 'claude-opus-4-6');

    const body = await preview({});

    expect(body.success).toBe(true);
    expect(body.summary.modelsTotal).toBe(2);
    expect(body.summary.reachable).toBe(2);
    expect(body.summary.blocked).toBe(0);
    expect(body.models.every((entry) => entry.reachable)).toBe(true);
  });

  it('blocks models outside an exact allow-list and names the reason', async () => {
    const alpha = await seedCredential('alpha');
    await seedChannel(alpha, 'gpt-5.2');
    await seedChannel(alpha, 'claude-opus-4-6');

    const body = await preview({ supportedModels: ['gpt-5.2'] });

    const byModel = new Map(body.models.map((entry) => [entry.model, entry]));
    expect(byModel.get('gpt-5.2')?.reachable).toBe(true);
    const blocked = byModel.get('claude-opus-4-6');
    expect(blocked?.reachable).toBe(false);
    expect(blocked?.reasons[0]?.code).toBe('model_not_allowed');
    expect(body.summary.reachable).toBe(1);
    expect(body.summary.blocked).toBe(1);
  });

  it('accepts re: regex rules and lets a new model match automatically', async () => {
    const alpha = await seedCredential('alpha');
    await seedChannel(alpha, 'claude-opus-4-6');
    await seedChannel(alpha, 'claude-sonnet-5-5');
    await seedChannel(alpha, 'gpt-6.1-sol');

    const body = await preview({ supportedModels: ['re:^claude-'] });

    const reachable = body.models.filter((entry) => entry.reachable).map((entry) => entry.model).sort();
    expect(reachable).toEqual(['claude-opus-4-6', 'claude-sonnet-5-5']);
    expect(body.models.find((entry) => entry.model === 'gpt-6.1-sol')?.reachable).toBe(false);
  });

  it('reports site and credential allow-lists as downstream_excluded', async () => {
    const alpha = await seedCredential('alpha');
    const beta = await seedCredential('beta');
    await seedChannel(alpha, 'gpt-5.2');
    await seedChannel(beta, 'claude-opus-4-6');

    const bySite = await preview({ allowedSiteIds: [alpha.site.id] });
    const blockedBySite = bySite.models.find((entry) => entry.model === 'claude-opus-4-6');
    expect(blockedBySite?.reachable).toBe(false);
    expect(blockedBySite?.reasons.map((reason) => reason.code)).toContain('downstream_excluded');

    const byCredential = await preview({
      allowedCredentialRefs: [{
        kind: 'account_token',
        siteId: alpha.site.id,
        accountId: alpha.account.id,
        tokenId: alpha.token.id,
      }],
    });
    const blockedByCredential = byCredential.models.find((entry) => entry.model === 'claude-opus-4-6');
    expect(blockedByCredential?.reachable).toBe(false);
    expect(blockedByCredential?.reasons.map((reason) => reason.code)).toContain('downstream_excluded');
  });

  it('rejects an invalid regex instead of silently matching nothing', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/downstream-keys/access-preview',
      payload: { supportedModels: ['re:(unclosed'] },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().success).toBe(false);
  });
});