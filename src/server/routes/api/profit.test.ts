import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProfitOverview } from '../../shared/profit.js';

const mocks = vi.hoisted(() => ({
  overview: vi.fn(),
  dimensions: vi.fn(),
  describe: vi.fn(),
  save: vi.fn(),
  clear: vi.fn(),
  testStored: vi.fn(),
  testCandidate: vi.fn(),
}));

vi.mock('../../services/profitService.js', () => ({ getProfitOverview: mocks.overview }));
vi.mock('../../services/downstreamUsageService.js', () => ({ fetchDimensions: mocks.dimensions }));
vi.mock('../../services/sub2apiReadOnlyDb.js', () => ({
  describeDbConfig: mocks.describe,
  saveDbConfig: mocks.save,
  clearDbConfig: mocks.clear,
  testDbConnection: mocks.testStored,
  testDsnConnection: mocks.testCandidate,
}));
// The rate-limit guard is infrastructure, not behaviour under test.
vi.mock('../../middleware/requestRateLimit.js', () => ({
  createRateLimitGuard: () => async () => undefined,
}));

import { profitRoutes } from './profit.js';

const UNCONFIGURED_OVERVIEW: ProfitOverview = {
  mode: 'today',
  day: '2026-12-02',
  timeZone: 'Asia/Shanghai',
  generatedAt: '2026-12-02T04:00:00.000Z',
  upstream: {
    amount: 1.5,
    sites: [{ siteId: 1, siteName: 'workbuddy', amount: 1.5, status: 'in-day', asOf: '2026-12-02T03:38:14.342Z' }],
    coverage: { total: 1, settled: 0, stale: 1, missing: 0 },
    oldestAsOf: '2026-12-02T03:38:14.342Z',
    newestAsOf: '2026-12-02T03:38:14.342Z',
  },
  downstream: {
    amount: null,
    requests: null,
    unattributed: 0,
    sites: [{ siteId: 1, siteName: 'workbuddy', amount: null, requests: null, status: 'unconfigured' }],
    configuredSites: 0,
    totalSites: 1,
  },
  profit: { amount: null, margin: null, low: null, high: null },
  groups: [],
  users: [],
  notices: [{ code: 'downstream-db-unconfigured', level: 'info' }],
  filters: { siteIds: [], groupIds: [], userIds: [] },
};

describe('profit API adapters', () => {
  const apps: ReturnType<typeof Fastify>[] = [];
  async function app() {
    const instance = Fastify();
    apps.push(instance);
    await instance.register(profitRoutes);
    return instance;
  }

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((instance) => instance.close()));
    vi.resetAllMocks();
  });

  it('answers 200 with an unconfigured downstream instead of failing', async () => {
    const instance = await app();
    mocks.overview.mockResolvedValue(UNCONFIGURED_OVERVIEW);
    const response = await instance.inject('/api/profit/overview?mode=today');
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.downstream.configuredSites).toBe(0);
    expect(body.downstream.amount).toBeNull();
    expect(body.notices[0].code).toBe('downstream-db-unconfigured');
  });

  it('parses list filters and passes them through once', async () => {
    const instance = await app();
    mocks.overview.mockResolvedValue(UNCONFIGURED_OVERVIEW);
    await instance.inject('/api/profit/overview?mode=settled&day=2026-12-01&siteIds=1,2&groupIds=3&userIds=4,5,5');
    expect(mocks.overview).toHaveBeenCalledWith({
      mode: 'settled',
      day: '2026-12-01',
      siteIds: [1, 2],
      groupIds: [3],
      userIds: [4, 5],
    });
  });

  it('reports a missing database configuration without an error status', async () => {
    const instance = await app();
    mocks.describe.mockResolvedValue({ siteId: 1, configured: false, host: null, database: null, updatedAt: null });
    const response = await instance.inject('/api/profit/db-config?siteId=1');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ configured: false });
  });

  it('rejects an invalid site id before touching the database', async () => {
    const instance = await app();
    expect((await instance.inject('/api/profit/db-config')).statusCode).toBe(400);
    expect((await instance.inject('/api/profit/db-config?siteId=abc')).statusCode).toBe(400);
    expect(mocks.describe).not.toHaveBeenCalled();
  });

  it('surfaces an invalid DSN as 400 and keeps the stored config untouched', async () => {
    const instance = await app();
    mocks.save.mockRejectedValue(new Error('invalid-dsn'));
    const response = await instance.inject({
      method: 'PUT',
      url: '/api/profit/db-config',
      payload: { siteId: 1, dsn: 'mysql://nope' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ message: 'invalid-dsn' });
    expect(mocks.clear).not.toHaveBeenCalled();
  });

  it('saves a valid DSN and returns the redacted view', async () => {
    const instance = await app();
    mocks.save.mockResolvedValue({ siteId: 1, configured: true, host: 'db:5432', database: 'sub2api', updatedAt: 'x' });
    const response = await instance.inject({
      method: 'PUT',
      url: '/api/profit/db-config',
      payload: { siteId: 1, dsn: 'postgres://ro:secret@db:5432/sub2api' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).not.toHaveProperty('dsn');
    expect(JSON.stringify(response.json())).not.toContain('secret');
  });

  it('tests a candidate DSN without persisting it', async () => {
    const instance = await app();
    mocks.testCandidate.mockResolvedValue({ status: 'ok', latencyMs: 12, serverVersion: '17.2', tables: { usageLogs: true, groups: true, users: true } });
    const response = await instance.inject({
      method: 'POST',
      url: '/api/profit/db-config/test',
      payload: { siteId: 1, dsn: 'postgres://ro:secret@db:5432/sub2api' },
    });
    expect(response.statusCode).toBe(200);
    expect(mocks.testCandidate).toHaveBeenCalledWith('postgres://ro:secret@db:5432/sub2api');
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('tests the stored DSN when no candidate is supplied', async () => {
    const instance = await app();
    mocks.testStored.mockResolvedValue({ status: 'unconfigured', latencyMs: null, serverVersion: null, tables: { usageLogs: false, groups: false, users: false } });
    const response = await instance.inject({ method: 'POST', url: '/api/profit/db-config/test', payload: { siteId: 2 } });
    expect(response.statusCode).toBe(200);
    expect(mocks.testStored).toHaveBeenCalledWith(2);
  });

  it('returns empty picker dimensions for an unconfigured site', async () => {
    const instance = await app();
    mocks.dimensions.mockResolvedValue({ ok: false, status: 'unconfigured' });
    const response = await instance.inject('/api/profit/dimensions?siteId=1');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'unconfigured', detail: undefined, groups: [], users: [], truncated: false });
  });

  it('clears a stored configuration', async () => {
    const instance = await app();
    mocks.clear.mockResolvedValue({ siteId: 3, configured: false, host: null, database: null, updatedAt: null });
    const response = await instance.inject({ method: 'DELETE', url: '/api/profit/db-config?siteId=3' });
    expect(response.statusCode).toBe(200);
    expect(mocks.clear).toHaveBeenCalledWith(3);
  });
});
