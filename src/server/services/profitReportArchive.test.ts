import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { profitArchiveDigest } from './profitReportSnapshot.js';
import { shiftUsageDay, usageDay } from './usageCollectionPolicy.js';

const mocks = vi.hoisted(() => ({ downstream: vi.fn(), settle: vi.fn(), config: vi.fn() }));
vi.mock('./downstreamUsageService.js', () => ({ fetchDownstreamDay: mocks.downstream }));
vi.mock('./usageCollectionService.js', () => ({ settleUsageDay: mocks.settle }));
vi.mock('./usageCollectionStore.js', () => ({ getUsageCollectionConfig: mocks.config, listUsageCollectedRecords: vi.fn() }));

type DbModule = typeof import('../db/index.js');
describe('confirmed profit reports with durable storage', () => {
  let database: DbModule;
  let service: typeof import('./profitService.js');
  let store: typeof import('./profitReportArchiveStore.js');
  let archives: typeof import('./profitReportArchiveService.js');
  const day = '2020-01-01';
  const timeZone = 'Asia/Shanghai';
  let dbPath: string;

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'metapi-profit-archive-'));
    process.env.DATA_DIR = dir;
    dbPath = join(dir, 'hub.db');
    await import('../db/migrate.js');
    database = await import('../db/index.js');
    service = await import('./profitService.js');
    store = await import('./profitReportArchiveStore.js');
    archives = await import('./profitReportArchiveService.js');
  });
  beforeEach(async () => {
    vi.resetAllMocks();
    const { db, schema } = database;
    await db.delete(schema.profitReportArchives).run();
    await db.delete(schema.adminSnapshots).run();
    await db.delete(schema.settings).run();
    await db.delete(schema.sites).run();
    await db.insert(schema.sites).values({ id: 1, name: 'Original site', url: 'https://profit.invalid', platform: 'sub2api', status: 'active' }).run();
    mocks.config.mockResolvedValue({ timeZone });
    mocks.downstream.mockResolvedValue({ ok: true, rows: [{ groupId: 7, groupName: 'Original group', userId: 9,
      userName: 'Original user', downstream: 30, requests: 300, usage: { model: 'model-a', hour: 9, billingType: 0,
        metrics: { inputTokens: 100, outputTokens: 50, cacheCreationTokens: 0, cacheReadTokens: 20, listAmount: 60,
          durationMs: 1000, durationSamples: 1, firstTokenMs: 100, firstTokenSamples: 1 } } }] });
    mocks.settle.mockResolvedValue([{ siteId: 1, status: 'settled', amount: 10, asOf: '2020-01-02T01:00:00Z' }]);
  });
  afterAll(async () => { await database.closeDbConnections(); delete process.env.DATA_DIR; });

  const preview = () => service.getProfitOverview({ mode: 'settled', day, groupIds: [7], exclusions: [] });
  const confirm = async () => {
    const report = await preview();
    return archives.archiveProfitReport({ day, groupIds: [7], exclusions: [], revision: report.revision, note: 'Checked' });
  };

  it('preserves the exact report across rule/site/source changes, cache cleanup and reconnect', async () => {
    const report = await confirm();
    expect(report.archive?.note).toBe('Checked');
    expect(report.analytics?.models[0].model).toBe('model-a');
    const { db, schema } = database;
    await db.delete(schema.sites).run();
    await db.delete(schema.adminSnapshots).run();
    await db.insert(schema.settings).values({ key: 'profit_scope', value: JSON.stringify({
      groupIds: [], exclusions: [{ groupId: 7, userId: 9 }], excludedGroupIds: [7],
    }) }).run();
    mocks.config.mockRejectedValue(new Error('current config unavailable'));
    mocks.downstream.mockRejectedValue(new Error('source logs gone'));
    mocks.settle.mockRejectedValue(new Error('upstream removed'));
    await database.switchRuntimeDatabase('sqlite', dbPath);
    const frozen = await service.getProfitOverview({ mode: 'settled', day, groupIds: [999], exclusions: [] });
    expect(frozen).toEqual(report);
    expect(frozen.upstream.sites[0].siteName).toBe('Original site');
    expect(frozen.groups[0].groupName).toBe('Original group');
    expect(frozen.users[0].userName).toBe('Original user');
    const listed = await store.listProfitReportArchives({ month: '2020-01' });
    expect(listed.items[0]).toMatchObject({ day, revenue: 30, upstream: 10, profit: 20 });
    expect((await store.listProfitReportArchives({ month: '2020-02' })).total).toBe(0);
  });

  it('makes repeated and concurrent confirmations idempotent without overwriting the first snapshot', async () => {
    const report = await preview();
    const input = { day, groupIds: [7], exclusions: [], revision: report.revision, note: 'first' };
    const [first, second] = await Promise.all([archives.archiveProfitReport(input), archives.archiveProfitReport({ ...input, note: 'second' })]);
    expect(first).toEqual(second);
    expect((await store.listProfitReportArchives()).total).toBe(1);
    expect(await archives.archiveProfitReport({ day, revision: 'wrong', note: 'overwrite' })).toEqual(first);
  });

  it('rejects a preview whose accounting rules have changed', async () => {
    const report = await preview();
    await database.db.insert(database.schema.settings).values({ key: 'profit_scope',
      value: JSON.stringify({ groupIds: [7], exclusions: [], excludedGroupIds: [7] }) }).run();
    await expect(archives.archiveProfitReport({ day, groupIds: [7], exclusions: [], revision: report.revision }))
      .rejects.toMatchObject({ statusCode: 409 });
    expect((await store.listProfitReportArchives()).total).toBe(0);
  });

  it.each(['today', 'future', 'invalid'])('rejects %s dates before touching source data', async (kind) => {
    const today = usageDay(new Date(), timeZone);
    const target = kind === 'today' ? today : kind === 'future' ? shiftUsageDay(today, 1) : '2026-02-30';
    await expect(archives.archiveProfitReport({ day: target, revision: 'x', groupIds: [7] })).rejects.toThrow();
    expect(mocks.downstream).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
  });

  it('rejects incomplete upstream figures and an unknown downstream side', async () => {
    mocks.settle.mockResolvedValue([{ siteId: 1, status: 'in-day', amount: 10, asOf: null }]);
    const report = await preview();
    await expect(archives.archiveProfitReport({ day, groupIds: [7], revision: report.revision })).rejects.toThrow('数据尚不完整');
    mocks.settle.mockResolvedValue([{ siteId: 1, status: 'settled', amount: 10, asOf: null }]);
    mocks.downstream.mockResolvedValue({ ok: false, status: 'unconfigured' });
    await expect(archives.archiveProfitReport({ day, groupIds: [7], revision: 'x' })).rejects.toThrow('数据尚不完整');
  });

  it('reports corrupt storage without deleting it or falling back to changed live data', async () => {
    await confirm();
    await database.db.update(database.schema.profitReportArchives).set({ payload: '{broken' })
      .where(eq(database.schema.profitReportArchives.day, day)).run();
    await expect(preview()).rejects.toThrow('完整性校验失败');
    expect((await database.db.select().from(database.schema.profitReportArchives).all())).toHaveLength(1);
  });

  it('detects edits to archive notes and summary metadata as corruption', async () => {
    await confirm();
    await database.db.update(database.schema.profitReportArchives).set({ note: 'altered note' })
      .where(eq(database.schema.profitReportArchives.day, day)).run();
    await expect(store.listProfitReportArchives()).rejects.toThrow('完整性校验失败');
  });

  it('carries the exact permanent record through a database migration', async () => {
    const report = await confirm();
    const { migrateCurrentDatabase } = await import('./databaseMigrationService.js');
    const destination = join(mkdtempSync(join(tmpdir(), 'metapi-profit-migrate-')), 'target.db');
    const result = await migrateCurrentDatabase({ dialect: 'sqlite', connectionString: destination, overwrite: false });
    expect(result.rows.profitReportArchives).toBe(1);
    const target = new Database(destination);
    try {
      const row = target.prepare('SELECT * FROM profit_report_archives').get() as { payload: string; digest: string };
      expect(JSON.parse(row.payload)).toMatchObject({ day, filters: report.filters, analytics: report.analytics });
      expect(profitArchiveDigest({ day: report.day, version: 1, timeZone, archivedAt: report.archive!.archivedAt,
        note: 'Checked', revenue: 30, upstream: 10, profit: 20, payload: row.payload })).toBe(row.digest);
      expect(target.prepare('SELECT count(*) AS n FROM profit_report_archives').get()).toEqual({ n: 1 });
    } finally { target.close(); }
  });

  it('roundtrips a report larger than the MySQL TEXT limit without truncation', async () => {
    const report = await preview();
    report.users = Array.from({ length: 1500 }, (_, index) => ({ ...report.users[0], userId: index + 1 }));
    const payload = JSON.stringify(report);
    expect(Buffer.byteLength(payload)).toBeGreaterThan(65535);
    const row = { day, version: 1, timeZone, archivedAt: new Date().toISOString(), note: '',
      revenue: 30, upstream: 10, profit: 20, payload, digest: '' };
    row.digest = profitArchiveDigest(row);
    await store.insertProfitReportArchive(row);
    expect((await store.readProfitReportArchive(day))?.users).toHaveLength(1500);
  });
});
