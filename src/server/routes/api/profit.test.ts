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
  readScope: vi.fn(),
  saveScope: vi.fn(),
  saveExclusions: vi.fn(),
  archive: vi.fn(),
  archiveList: vi.fn(),
  readArchive: vi.fn(),
}));

vi.mock('../../services/profitService.js', () => ({ getProfitOverview: mocks.overview }));
vi.mock('../../services/profitReportArchiveStore.js', () => ({ listProfitReportArchives: mocks.archiveList, readProfitReportArchive: mocks.readArchive }));
vi.mock('../../services/profitReportArchiveService.js', () => ({
  archiveProfitReport: mocks.archive,
  ProfitArchiveError: class extends Error { constructor(message: string, public statusCode = 400) { super(message); } },
}));
vi.mock('../../services/downstreamUsageService.js', () => ({ fetchDimensions: mocks.dimensions }));
vi.mock('../../services/sub2apiReadOnlyDb.js', () => ({
  describeDbConfig: mocks.describe,
  saveDbConfig: mocks.save,
  clearDbConfig: mocks.clear,
  testDbConnection: mocks.testStored,
  testDsnConnection: mocks.testCandidate,
}));
vi.mock('../../services/profitScopeStore.js', () => ({
  readProfitScope: mocks.readScope,
  saveProfitScope: mocks.saveScope,
  saveProfitExclusions: mocks.saveExclusions,
}));
// The rate-limit guard is infrastructure, not behaviour under test.
vi.mock('../../middleware/requestRateLimit.js', () => ({
  createRateLimitGuard: () => async () => undefined,
}));

import { profitRoutes } from './profit.js';
import { ProfitArchiveError } from '../../services/profitReportArchiveService.js';

const UNCONFIGURED: ProfitOverview = {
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
  downstream: { amount: null, requests: null, excluded: 0, excludedByUser: 0, excludedByGroup: 0, configured: false, source: 'live' },
  profit: { amount: null, margin: null, low: null, high: null },
  groups: [],
  users: [],
  notices: [{ code: 'downstream-db-unconfigured', level: 'info' }],
  filters: { groupIds: [], exclusions: [], excludedGroupIds: [] },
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
    mocks.overview.mockResolvedValue(UNCONFIGURED);
    const response = await instance.inject('/api/profit/overview?mode=today');
    expect(response.statusCode).toBe(200);
    expect(response.json().downstream.configured).toBe(false);
    expect(response.json().notices[0].code).toBe('downstream-db-unconfigured');
  });

  it('adapts archive browsing and returns 404 for a missing archive', async () => {
    const instance = await app();
    mocks.archiveList.mockResolvedValue({ items: [], total: 0, page: 2, pageSize: 20 });
    expect((await instance.inject('/api/profit/archives?page=2&month=2020-01')).statusCode).toBe(200);
    expect(mocks.archiveList).toHaveBeenCalledWith({ page: 2, month: '2020-01' });
    mocks.readArchive.mockResolvedValue(null);
    expect((await instance.inject('/api/profit/archives/2020-01-01')).statusCode).toBe(404);
    expect(mocks.readArchive).toHaveBeenCalledWith('2020-01-01');
  });

  it('delegates confirmation and preserves preview-conflict status', async () => {
    const instance = await app();
    const payload = { day: '2020-01-01', revision: 'old', groupIds: [7], exclusions: [], note: 'reviewed' };
    mocks.archive.mockRejectedValue(new ProfitArchiveError('refresh required', 409));
    const response = await instance.inject({ method: 'POST', url: '/api/profit/archives', payload });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ message: 'refresh required' });
    expect(mocks.archive).toHaveBeenCalledWith(payload);
    expect(mocks.overview).not.toHaveBeenCalled();
  });

  it('parses the scope, the pair exclusions and the day and passes them through once', async () => {
    const instance = await app();
    mocks.overview.mockResolvedValue(UNCONFIGURED);
    await instance.inject('/api/profit/overview?mode=settled&day=2026-12-01&groupIds=3,4&excludePairs=7:9,7:9,8:10,bad');
    expect(mocks.overview).toHaveBeenCalledWith({
      mode: 'settled',
      day: '2026-12-01',
      groupIds: [3, 4],
      // Duplicates collapse, malformed pairs are dropped.
      exclusions: [{ groupId: 7, userId: 9 }, { groupId: 8, userId: 10 }],
    });
  });

  it('reports a missing platform configuration without an error status', async () => {
    const instance = await app();
    mocks.describe.mockResolvedValue({ configured: false, host: null, database: null, updatedAt: null });
    const response = await instance.inject('/api/profit/db-config');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ configured: false });
  });

  it('surfaces an invalid DSN as 400 and keeps the stored config untouched', async () => {
    const instance = await app();
    mocks.save.mockRejectedValue(new Error('invalid-dsn'));
    const response = await instance.inject({
      method: 'PUT',
      url: '/api/profit/db-config',
      payload: { dsn: 'mysql://nope' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ message: 'invalid-dsn' });
    expect(mocks.clear).not.toHaveBeenCalled();
  });

  it('saves a valid DSN and returns a redacted view', async () => {
    const instance = await app();
    mocks.save.mockResolvedValue({ configured: true, host: 'db:5432', database: 'sub2api', updatedAt: 'x' });
    const response = await instance.inject({
      method: 'PUT',
      url: '/api/profit/db-config',
      payload: { dsn: 'postgres://ro:secret@db:5432/sub2api' },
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
      payload: { dsn: 'postgres://ro:secret@db:5432/sub2api' },
    });
    expect(response.statusCode).toBe(200);
    expect(mocks.testCandidate).toHaveBeenCalledWith('postgres://ro:secret@db:5432/sub2api');
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('accepts the five connection fields as well as a full DSN', async () => {
    const instance = await app();
    mocks.save.mockResolvedValue({ configured: true, host: 'db', port: '5432', database: 'sub2api', user: 'ro', updatedAt: 'x' });
    const fields = { host: 'db', port: '5432', database: 'sub2api', user: 'ro', password: 'pw' };
    const response = await instance.inject({ method: 'PUT', url: '/api/profit/db-config', payload: fields });
    expect(response.statusCode).toBe(200);
    // The route hands the fields to the service, which owns DSN assembly.
    expect(mocks.save).toHaveBeenCalledWith(fields);
  });

  it('tests stored DSN when no candidate is supplied', async () => {
    const instance = await app();
    mocks.testStored.mockResolvedValue({ status: 'unconfigured', latencyMs: null, serverVersion: null, tables: { usageLogs: false, groups: false, users: false } });
    const response = await instance.inject({ method: 'POST', url: '/api/profit/db-config/test', payload: {} });
    expect(response.statusCode).toBe(200);
    expect(mocks.testStored).toHaveBeenCalled();
  });

  it('clears the stored configuration', async () => {
    const instance = await app();
    mocks.clear.mockResolvedValue({ configured: false, host: null, database: null, updatedAt: null });
    const response = await instance.inject({ method: 'DELETE', url: '/api/profit/db-config' });
    expect(response.statusCode).toBe(200);
    expect(mocks.clear).toHaveBeenCalled();
  });

  it('returns empty picker dimensions for an unconfigured platform', async () => {
    const instance = await app();
    mocks.dimensions.mockResolvedValue({ ok: false, status: 'unconfigured' });
    const response = await instance.inject('/api/profit/dimensions');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'unconfigured', detail: undefined, groups: [], users: [], truncated: false });
  });

  it('reads and writes the declared scope with its pair exclusions', async () => {
    const instance = await app();
    const scope = { groupIds: [7], exclusions: [{ groupId: 7, userId: 9 }] };
    mocks.readScope.mockResolvedValue(scope);
    expect((await instance.inject('/api/profit/scope')).json()).toEqual(scope);

    mocks.saveScope.mockResolvedValue({ groupIds: [7, 9], exclusions: [{ groupId: 9, userId: 3 }] });
    const response = await instance.inject({
      method: 'PUT',
      url: '/api/profit/scope',
      payload: { groupIds: [7, 9], exclusions: [{ groupId: 9, userId: 3 }] },
    });
    expect(response.statusCode).toBe(200);
    expect(mocks.saveScope).toHaveBeenCalledWith({
      groupIds: [7, 9],
      exclusions: [{ groupId: 9, userId: 3 }],
    });
  });

  it('serves the exclusion workspace together with the platform catalog', async () => {
    const instance = await app();
    mocks.readScope.mockResolvedValue({ groupIds: [7], exclusions: [{ groupId: 7, userId: 5 }] });
    mocks.dimensions.mockResolvedValue({
      ok: true,
      dimensions: {
        groups: [{ groupId: 7, name: 'mine', platform: null, status: null }],
        users: [{ userId: 5, name: 'me', email: null }],
        truncated: false,
      },
    });

    const response = await instance.inject('/api/profit/exclusions?search=me');

    expect(response.statusCode).toBe(200);
    expect(mocks.dimensions).toHaveBeenCalledWith('me');
    expect(response.json()).toMatchObject({
      status: 'ok',
      groupIds: [7],
      exclusions: [{ groupId: 7, userId: 5 }],
      truncated: false,
    });
  });

  it('writes exclusion pairs only, leaving the claimed groups to their owner', async () => {
    const instance = await app();
    mocks.saveExclusions.mockResolvedValue({ groupIds: [7], exclusions: [{ groupId: 9, userId: 3 }] });

    const response = await instance.inject({
      method: 'PUT',
      url: '/api/profit/exclusions',
      payload: { exclusions: [{ groupId: 9, userId: 3 }] },
    });

    expect(response.statusCode).toBe(200);
    expect(mocks.saveExclusions).toHaveBeenCalledWith([{ groupId: 9, userId: 3 }], undefined);
    expect(mocks.saveScope).not.toHaveBeenCalled();
  });

  it('passes whole-group exclusions through and returns the saved rules', async () => {
    const instance = await app();
    const rules = { groupIds: [7], exclusions: [{ groupId: 7, userId: 5 }], excludedGroupIds: [7, 11] };
    mocks.saveExclusions.mockResolvedValue(rules);
    const response = await instance.inject({
      method: 'PUT', url: '/api/profit/exclusions',
      payload: { exclusions: rules.exclusions, excludedGroupIds: rules.excludedGroupIds },
    });
    expect(mocks.saveExclusions).toHaveBeenCalledWith(rules.exclusions, [7, 11]);
    expect(response.json()).toEqual(rules);
  });

  it('preserves the distinction between unspecified and explicitly empty pairs', async () => {
    const instance = await app();
    mocks.overview.mockResolvedValue(UNCONFIGURED);
    await instance.inject('/api/profit/overview?groupIds=7&excludePairs=');
    expect(mocks.overview).toHaveBeenLastCalledWith(expect.objectContaining({ exclusions: [] }));
    await instance.inject('/api/profit/overview?groupIds=7');
    expect(mocks.overview).toHaveBeenLastCalledWith(expect.objectContaining({ exclusions: undefined }));
  });
});
