import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProfitDayRecord } from './profitDayStore.js';
import { usageDay, shiftUsageDay } from './usageCollectionPolicy.js';

const mocks = vi.hoisted(() => ({
  sites: [] as Array<{ id: number; name: string; platform: string; status: string }>,
  readProfitDay: vi.fn(),
  writeProfitDay: vi.fn(),
  fetchDownstreamDay: vi.fn(),
  settleUsageDay: vi.fn(),
  config: vi.fn(),
  records: vi.fn(),
  scope: vi.fn(),
  readReportArchive: vi.fn(),
}));

vi.mock('../db/index.js', () => ({
  db: {
    select: () => ({
      from: (table: { kind: string }) => ({
        all: async () => (table.kind === 'accounts' ? [] : mocks.sites),
      }),
    }),
  },
  schema: {
    sites: { kind: 'sites', id: 'id', name: 'name', platform: 'platform', status: 'status' },
    accounts: { kind: 'accounts', id: 'id', siteId: 'siteId' },
  },
}));
vi.mock('./profitDayStore.js', () => ({
  readProfitDay: mocks.readProfitDay,
  writeProfitDay: mocks.writeProfitDay,
}));
vi.mock('./profitScopeStore.js', () => ({ readProfitScope: mocks.scope }));
vi.mock('./profitReportArchiveStore.js', () => ({ readProfitReportArchive: mocks.readReportArchive }));
vi.mock('./downstreamUsageService.js', () => ({ fetchDownstreamDay: mocks.fetchDownstreamDay }));
vi.mock('./usageCollectionService.js', () => ({ settleUsageDay: mocks.settleUsageDay }));
vi.mock('./usageCollectionStore.js', () => ({
  getUsageCollectionConfig: mocks.config,
  listUsageCollectedRecords: mocks.records,
}));

import { getProfitOverview } from './profitService.js';

const TIME_ZONE = 'Asia/Shanghai';
const TODAY = usageDay(new Date(), TIME_ZONE);
const YESTERDAY = shiftUsageDay(TODAY, -1);

/** Two groups: one that belongs to this installation, one that does not. */
const GRAIN = [
  { groupId: 7, groupName: 'mine', userId: 9, userName: 'u9', downstream: 30, requests: 300 },
  { groupId: 8, groupName: 'other-seller', userId: 10, userName: 'u10', downstream: 20, requests: 200 },
];

function archive(overrides: Partial<ProfitDayRecord> = {}): ProfitDayRecord {
  return {
    day: YESTERDAY,
    timeZone: TIME_ZONE,
    final: true,
    capturedAt: `${YESTERDAY}T23:59:00.000Z`,
    rows: GRAIN,
    upstream: { amount: 10, sites: [{ siteId: 1, siteName: 'site-1', amount: 10, status: 'settled' }] },
    ...overrides,
  };
}

describe('profit downstream scope and archive', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.sites = [{ id: 1, name: 'site-1', platform: 'sub2api', status: 'active' }];
    mocks.config.mockResolvedValue({ timeZone: TIME_ZONE, defaults: {}, sites: {} });
    mocks.records.mockResolvedValue([]);
    mocks.readProfitDay.mockResolvedValue(null);
    mocks.readReportArchive.mockResolvedValue(null);
    mocks.settleUsageDay.mockResolvedValue([
      { accountId: 11, siteId: 1, siteName: 'site-1', status: 'settled', amount: 10, asOf: `${YESTERDAY}T16:30:00.000Z` },
    ]);
    mocks.fetchDownstreamDay.mockResolvedValue({ ok: true, rows: GRAIN });
    mocks.scope.mockResolvedValue({ groupIds: [], exclusions: [], excludedGroupIds: [] });
  });

  it('counts only the claimed groups and reports what it excluded', async () => {
    const overview = await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [7] });

    // 30 of 50 belongs to us; the other seller's 20 is excluded, not hidden.
    expect(overview.downstream.amount).toBe(30);
    expect(overview.downstream.requests).toBe(300);
    expect(overview.downstream.excluded).toBe(20);
    expect(overview.profit.amount).toBe(20);
    expect(overview.groups.map((group) => [group.groupName, group.selected])).toEqual([
      ['mine', true],
      ['other-seller', false],
    ]);
    // Users are only listed inside the claimed scope.
    expect(overview.users.map((user) => user.userName)).toEqual(['u9']);
  });

  it('applies the saved exclusions to every day when the caller passes none', async () => {
    mocks.scope.mockResolvedValue({ groupIds: [7], exclusions: [{ groupId: 7, userId: 9 }] });

    const overview = await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [7] });

    // The saved list is a standing decision, not a per-request filter.
    expect(overview.filters.exclusions).toEqual([{ groupId: 7, userId: 9 }]);
    expect(overview.downstream.amount).toBe(0);
    expect(overview.downstream.excludedByUser).toBe(30);
  });

  it('lets an explicit list win over the saved one', async () => {
    mocks.scope.mockResolvedValue({ groupIds: [7], exclusions: [{ groupId: 7, userId: 9 }] });

    const overview = await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [7], exclusions: [] });

    expect(overview.filters.exclusions).toEqual([]);
    expect(overview.downstream.amount).toBe(30);
    expect(overview.downstream.excludedByUser).toBe(0);
  });

  it('refuses to report a total when no group is claimed', async () => {
    const overview = await getProfitOverview({ mode: 'settled', day: YESTERDAY });

    // The platform's 50 would include another seller's traffic, so there is no
    // honest downstream figure to show yet.
    expect(overview.downstream.amount).toBeNull();
    expect(overview.downstream.configured).toBe(true);
    expect(overview.notices.map((notice) => notice.code)).toContain('downstream-scope-required');
  });

  it('archives the full grain on a closed day so a later scope still works', async () => {
    await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [7] });

    const written = mocks.writeProfitDay.mock.calls[0]?.[0] as ProfitDayRecord;
    expect(written).toMatchObject({ day: YESTERDAY, final: true });
    // Both groups are stored even though only one was claimed.
    expect(written.rows).toHaveLength(2);
    expect(written.upstream.amount).toBe(10);
  });

  it('serves a closed day from the archive without touching the platform', async () => {
    mocks.readProfitDay.mockResolvedValue(archive());

    const overview = await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [7] });

    expect(mocks.fetchDownstreamDay).not.toHaveBeenCalled();
    expect(mocks.settleUsageDay).not.toHaveBeenCalled();
    expect(overview.downstream.source).toBe('archive');
    expect(overview.downstream.amount).toBe(30);
    expect(overview.notices.map((notice) => notice.code)).toContain('profit-archived');
    expect(mocks.writeProfitDay).not.toHaveBeenCalled();
  });

  it('does not overwrite a final record with a poorer read', async () => {
    mocks.readProfitDay.mockResolvedValue(archive({ final: true }));

    await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [7] });

    expect(mocks.writeProfitDay).not.toHaveBeenCalled();
  });

  it('drops an excluded group × user pair from the revenue and reports what was dropped', async () => {
    const overview = await getProfitOverview({
      mode: 'settled',
      day: YESTERDAY,
      groupIds: [7],
      exclusions: [{ groupId: 7, userId: 9 }],
    });

    // The grain is fetched whole; exclusion is applied when interpreting it.
    expect(mocks.fetchDownstreamDay).toHaveBeenCalledWith({ day: YESTERDAY, timeZone: TIME_ZONE });
    expect(overview.downstream.amount).toBe(0);
    expect(overview.downstream.excludedByUser).toBe(30);
    expect(overview.users.map((user) => [user.groupId, user.userName, user.excluded]))
      .toEqual([[7, 'u9', true]]);
    // The archive still stores the complete day, so the exclusion can be undone later.
    const written = mocks.writeProfitDay.mock.calls[0]?.[0] as ProfitDayRecord;
    expect(written.rows).toHaveLength(2);
  });

  it('only excludes the pair, not the same user in another claimed group', async () => {
    // The same account is mine in group 7 but a paying customer in group 8.
    mocks.fetchDownstreamDay.mockResolvedValue({
      ok: true,
      rows: [
        { groupId: 7, groupName: 'mine', userId: 9, userName: 'u9', downstream: 30, requests: 300 },
        { groupId: 8, groupName: 'mine-too', userId: 9, userName: 'u9', downstream: 12, requests: 120 },
      ],
    });

    const overview = await getProfitOverview({
      mode: 'settled',
      day: YESTERDAY,
      groupIds: [7, 8],
      exclusions: [{ groupId: 7, userId: 9 }],
    });

    // Group 8's spend survives even though the user id matches.
    expect(overview.downstream.amount).toBe(12);
    expect(overview.downstream.excludedByUser).toBe(30);
    expect(overview.users.map((user) => [user.groupId, user.excluded])).toEqual([[7, true], [8, false]]);
  });

  it('never archives today', async () => {
    await getProfitOverview({ mode: 'today', groupIds: [7] });

    expect(mocks.fetchDownstreamDay).toHaveBeenCalledTimes(1);
    expect(mocks.writeProfitDay).not.toHaveBeenCalled();
  });

  it.each(['today', 'settled'] as const)('excludes an entire group including future users in %s without double counting pairs', async (mode) => {
    const rows = [
      ...GRAIN,
      { groupId: 7, groupName: 'mine', userId: 99, userName: 'new-user', downstream: 5, requests: 50 },
    ];
    mocks.scope.mockResolvedValue({ groupIds: [7, 8], excludedGroupIds: [7], exclusions: [{ groupId: 7, userId: 9 }] });
    mocks.fetchDownstreamDay.mockResolvedValue({ ok: true, rows });
    const overview = await getProfitOverview({ mode, day: YESTERDAY, groupIds: [7, 8] });
    expect(overview.downstream).toMatchObject({ amount: 20, requests: 200, excluded: 0, excludedByGroup: 35, excludedByUser: 0 });
    expect(overview.groups.find((group) => group.groupId === 7)).toMatchObject({ downstream: 35, revenue: 0, requests: 350, excluded: true });
    expect(overview.groups.find((group) => group.groupId === 8)?.revenue).toBe(20);
    expect(overview.users.filter((user) => user.groupId === 7)).toEqual([
      expect.objectContaining({ userId: 9, excluded: true, excludedByGroup: true }),
      expect.objectContaining({ userId: 99, excluded: true, excludedByGroup: true }),
    ]);
    if (mode === 'settled') {
      expect(overview.upstream.amount).toBe(10);
      expect(overview.profit.amount).toBe(10);
      expect(mocks.writeProfitDay.mock.calls[0][0].rows).toEqual(rows);
    }
  });

  it('reinterprets final archives and restores preserved pair rules when a group is included again', async () => {
    const rows = [...GRAIN, { groupId: 7, groupName: 'mine', userId: 99, userName: 'new-user', downstream: 5, requests: 50 }];
    mocks.readProfitDay.mockResolvedValue(archive({ rows }));
    mocks.scope.mockResolvedValue({ groupIds: [7], excludedGroupIds: [7], exclusions: [{ groupId: 7, userId: 9 }] });
    const excluded = await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [7] });
    expect(excluded.downstream).toMatchObject({ amount: 0, requests: 0, excludedByGroup: 35, excludedByUser: 0 });
    expect(excluded.upstream.amount).toBe(10);
    mocks.scope.mockResolvedValue({ groupIds: [7], excludedGroupIds: [], exclusions: [{ groupId: 7, userId: 9 }] });
    const restored = await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [7] });
    expect(restored.downstream).toMatchObject({ amount: 5, requests: 50, excludedByGroup: 0, excludedByUser: 30 });
    expect(mocks.fetchDownstreamDay).not.toHaveBeenCalled();
    expect(mocks.settleUsageDay).not.toHaveBeenCalled();
    expect(mocks.writeProfitDay).not.toHaveBeenCalled();
    expect(rows).toHaveLength(3);
  });

  it('counts an excluded group outside the owned scope only as outside-scope spend', async () => {
    mocks.scope.mockResolvedValue({ groupIds: [8], excludedGroupIds: [7], exclusions: [] });
    const overview = await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [8] });
    expect(overview.downstream).toMatchObject({ amount: 20, excluded: 30, excludedByGroup: 0, excludedByUser: 0 });
  });

  it('counts only paying users as revenue in a mixed free group with no upstream cost', async () => {
    mocks.readProfitDay.mockResolvedValue(archive({
      rows: [
        { groupId: 7, groupName: 'free', userId: 9, userName: 'me', downstream: 10, requests: 100 },
        { groupId: 7, groupName: 'free', userId: 10, userName: 'customer', downstream: 20, requests: 200 },
      ],
      upstream: { amount: 0, sites: [{ siteId: 1, siteName: 'site-1', amount: 0, status: 'settled' }] },
    }));
    mocks.scope.mockResolvedValue({ groupIds: [7], excludedGroupIds: [], exclusions: [{ groupId: 7, userId: 9 }] });
    const overview = await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [7] });
    expect(overview.downstream).toMatchObject({ amount: 20, excludedByUser: 10 });
    expect(overview.groups[0]).toMatchObject({ downstream: 30, revenue: 20 });
    expect(overview.upstream.amount).toBe(0);
    expect(overview.profit.amount).toBe(20);
  });

  it('does not write an empty record when the platform is unreachable', async () => {
    mocks.fetchDownstreamDay.mockResolvedValue({ ok: false, status: 'unconfigured' });

    const overview = await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [7] });

    expect(overview.downstream.configured).toBe(false);
    expect(overview.notices.map((notice) => notice.code)).toContain('downstream-db-unconfigured');
    expect(mocks.writeProfitDay).not.toHaveBeenCalled();
  });

  it('archives model/hour metrics and reinterprets them without refetching a closed day', async () => {
    const rows = [
      { ...GRAIN[0], usage: { model: 'model-a', hour: 9, billingType: 0, metrics: {
        inputTokens: 100, outputTokens: 50, cacheCreationTokens: 0, cacheReadTokens: 20, listAmount: 60,
        durationMs: 1000, durationSamples: 1, firstTokenMs: 100, firstTokenSamples: 1,
      } } },
    ];
    mocks.fetchDownstreamDay.mockResolvedValue({ ok: true, rows });
    const live = await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [7] });
    expect(live.analytics?.totals.revenue).toBe(live.downstream.amount);
    const written = mocks.writeProfitDay.mock.calls[0][0] as ProfitDayRecord;
    expect(written.rows[0].usage).toEqual(rows[0].usage);
    mocks.readProfitDay.mockResolvedValue(written);
    mocks.fetchDownstreamDay.mockClear();
    mocks.scope.mockResolvedValue({ groupIds: [7], exclusions: [], excludedGroupIds: [7] });
    const saved = await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [7] });
    expect(saved.analytics?.totals).toMatchObject({ revenue: 0, requests: 300, inputTokens: 100 });
    expect(saved.downstream.amount).toBe(0);
    expect(mocks.fetchDownstreamDay).not.toHaveBeenCalled();
  });

  it('distinguishes a downstream read failure from a missing ownership scope', async () => {
    mocks.fetchDownstreamDay.mockResolvedValue({ ok: false, status: 'error', detail: 'timeout' });
    const result = await getProfitOverview({ mode: 'today', groupIds: [7] });
    expect(result.downstream).toMatchObject({ status: 'error', amount: null });
    expect(result.notices.map((notice) => notice.code)).toContain('downstream-db-error');
    expect(result.notices.map((notice) => notice.code)).not.toContain('downstream-scope-required');
    expect(result.analytics).toBeNull();
  });

  it('reads a confirmed old report before consulting any current config or source', async () => {
    const day = '2020-01-01';
    const frozen = { day, archive: { archivedAt: '2020-01-02' }, filters: { groupIds: [99] } };
    mocks.readReportArchive.mockResolvedValue(frozen);
    mocks.config.mockRejectedValue(new Error('current config unavailable'));
    expect(await getProfitOverview({ mode: 'settled', day, groupIds: [7], exclusions: [] })).toEqual(frozen);
    expect(mocks.config).not.toHaveBeenCalled();
    expect(mocks.scope).not.toHaveBeenCalled();
    expect(mocks.fetchDownstreamDay).not.toHaveBeenCalled();
    expect(mocks.settleUsageDay).not.toHaveBeenCalled();
    expect(mocks.writeProfitDay).not.toHaveBeenCalled();
  });

  it('does not clamp dates to a different historical day', async () => {
    const day = '2020-01-01';
    expect((await getProfitOverview({ mode: 'settled', day, groupIds: [7] })).day).toBe(day);
    expect(mocks.fetchDownstreamDay).toHaveBeenCalledWith(expect.objectContaining({ day }));
  });

  it('never marks a partially collected raw history final', async () => {
    mocks.settleUsageDay.mockResolvedValue([{ siteId: 1, status: 'in-day', amount: 5, asOf: null }]);
    await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [7] });
    expect(mocks.writeProfitDay).toHaveBeenCalledWith(expect.objectContaining({ final: false }));
  });
});
