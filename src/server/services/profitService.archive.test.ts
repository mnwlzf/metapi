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

function archive(overrides: Partial<ProfitDayRecord> = {}): ProfitDayRecord {
  return {
    siteId: 1,
    siteName: 'site-1',
    day: YESTERDAY,
    timeZone: TIME_ZONE,
    final: true,
    capturedAt: `${YESTERDAY}T23:59:00.000Z`,
    downstream: { amount: 30, requests: 300, unattributed: 2 },
    upstream: { amount: 10 },
    profit: { amount: 20, margin: 20 / 30 },
    groups: [{ siteId: 1, groupId: 7, groupName: 'G7', downstream: 28, requests: 280 }],
    users: [{ siteId: 1, userId: 9, userName: 'u9', downstream: 30, requests: 300 }],
    ...overrides,
  };
}

describe('profit archive', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.sites = [{ id: 1, name: 'site-1', platform: 'sub2api', status: 'active' }];
    mocks.config.mockResolvedValue({ timeZone: TIME_ZONE, defaults: {}, sites: {} });
    mocks.records.mockResolvedValue([]);
    mocks.readProfitDay.mockResolvedValue(null);
    mocks.settleUsageDay.mockResolvedValue([
      { accountId: 11, siteId: 1, siteName: 'site-1', status: 'settled', amount: 10, asOf: `${YESTERDAY}T16:30:00.000Z` },
    ]);
    mocks.fetchDownstreamDay.mockResolvedValue({
      ok: true,
      rows: [{ groupId: 7, groupName: 'G7', userId: 9, userName: 'u9', downstream: 30, requests: 300 }],
    });
  });

  it('serves a closed day from the archive without touching the site database', async () => {
    mocks.readProfitDay.mockResolvedValue(archive());

    const overview = await getProfitOverview({ mode: 'settled', day: YESTERDAY });

    // The upstream is not re-read either: a final record already owns both sides.
    expect(mocks.settleUsageDay).not.toHaveBeenCalled();
    expect(mocks.fetchDownstreamDay).not.toHaveBeenCalled();
    expect(overview.downstream.amount).toBe(30);
    expect(overview.downstream.sites[0]).toMatchObject({ status: 'ok', source: 'archive' });
    expect(overview.upstream.amount).toBe(10);
    expect(overview.profit.amount).toBe(20);
    expect(overview.notices.map((notice) => notice.code)).toContain('profit-archived');
    // Re-archiving a final record must not happen.
    expect(mocks.writeProfitDay).not.toHaveBeenCalled();
  });

  it('archives a closed day the first time it is computed', async () => {
    const overview = await getProfitOverview({ mode: 'settled', day: YESTERDAY });

    expect(mocks.fetchDownstreamDay).toHaveBeenCalledWith({
      siteId: 1, day: YESTERDAY, timeZone: TIME_ZONE, groupIds: [], userIds: [],
    });
    expect(overview.downstream.sites[0].source).toBe('live');
    const written = mocks.writeProfitDay.mock.calls[0]?.[0] as ProfitDayRecord;
    expect(written).toMatchObject({ siteId: 1, day: YESTERDAY, final: true });
    expect(written.downstream?.amount).toBe(30);
    expect(written.upstream.amount).toBe(10);
    expect(written.profit.amount).toBe(20);
    expect(written.groups).toHaveLength(1);
  });

  it('keeps an existing record when the database is no longer reachable', async () => {
    // Archived but not final: the upstream side was missing when it was captured.
    mocks.readProfitDay.mockResolvedValue(archive({ final: false, upstream: { amount: null }, profit: { amount: null, margin: null } }));
    mocks.fetchDownstreamDay.mockResolvedValue({ ok: false, status: 'error', detail: 'ECONNREFUSED' });

    await getProfitOverview({ mode: 'settled', day: YESTERDAY });

    const written = mocks.writeProfitDay.mock.calls[0]?.[0] as ProfitDayRecord;
    // Downstream is preserved from the archive instead of being erased.
    expect(written.downstream?.amount).toBe(30);
    expect(written.final).toBe(false);
  });

  it('does not serve a filtered view from an unfiltered archive', async () => {
    mocks.readProfitDay.mockResolvedValue(archive());

    await getProfitOverview({ mode: 'settled', day: YESTERDAY, groupIds: [7] });

    // A group filter cannot be carved out of a day total, so it must query live.
    expect(mocks.fetchDownstreamDay).toHaveBeenCalledTimes(1);
    // And a filtered result must never be archived as the day's record.
    expect(mocks.writeProfitDay).not.toHaveBeenCalled();
  });

  it('never archives today', async () => {
    await getProfitOverview({ mode: 'today' });

    expect(mocks.fetchDownstreamDay).toHaveBeenCalledTimes(1);
    expect(mocks.writeProfitDay).not.toHaveBeenCalled();
  });

  it('does not write an empty record when nothing is known', async () => {
    mocks.fetchDownstreamDay.mockResolvedValue({ ok: false, status: 'unconfigured' });

    await getProfitOverview({ mode: 'settled', day: YESTERDAY });

    expect(mocks.writeProfitDay).not.toHaveBeenCalled();
  });
});
