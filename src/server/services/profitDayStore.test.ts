import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProfitDayRecord } from './profitDayStore.js';

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
  keys: [] as Array<{ snapshotKey: string }>,
}));

vi.mock('./adminSnapshotStore.js', () => ({
  readAdminSnapshot: mocks.read,
  writeAdminSnapshot: mocks.write,
}));
vi.mock('../db/index.js', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ all: async () => mocks.keys }),
      }),
    }),
  },
  schema: { adminSnapshots: { namespace: 'namespace', snapshotKey: 'snapshot_key' } },
}));

import { listProfitDays, readProfitDay, writeProfitDay } from './profitDayStore.js';

function record(overrides: Partial<ProfitDayRecord> = {}): ProfitDayRecord {
  return {
    siteId: 3,
    siteName: 'site-3',
    day: '2026-12-01',
    timeZone: 'Asia/Shanghai',
    final: true,
    capturedAt: '2026-12-02T00:10:00.000Z',
    downstream: { amount: 12, requests: 120, unattributed: 0 },
    upstream: { amount: 5 },
    profit: { amount: 7, margin: 7 / 12 },
    groups: [],
    users: [],
    ...overrides,
  };
}

describe('profit day store', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.keys = [];
  });

  it('keeps the day for longer than a sub2api cleanup window', async () => {
    await writeProfitDay(record());

    const [identity, envelope] = mocks.write.mock.calls[0];
    expect(identity).toEqual({ namespace: 'profit-day', key: '3:2026-12-01' });
    expect(envelope.payload).toMatchObject({ siteId: 3, day: '2026-12-01' });
    const retainedDays = (Date.parse(envelope.expiresAt) - Date.parse(envelope.generatedAt)) / 86_400_000;
    expect(retainedDays).toBeGreaterThan(300);
    expect(envelope.staleUntil).toBe(envelope.expiresAt);
  });

  it('reads back only a record that matches the requested site and day', async () => {
    mocks.read.mockResolvedValue({ payload: record() });
    await expect(readProfitDay(3, '2026-12-01')).resolves.toMatchObject({ siteId: 3, day: '2026-12-01' });

    // A payload stored under the wrong key must not be served as this day.
    mocks.read.mockResolvedValue({ payload: record({ day: '2026-11-30' }) });
    await expect(readProfitDay(3, '2026-12-01')).resolves.toBeNull();

    mocks.read.mockResolvedValue(null);
    await expect(readProfitDay(3, '2026-12-01')).resolves.toBeNull();
  });

  it('lists a day across sites, decoding the quoted snapshot keys', async () => {
    // The durable store JSON-encodes keys, so real rows look like `"3:2026-12-01"`.
    mocks.keys = [
      { snapshotKey: '"3:2026-12-01"' },
      { snapshotKey: '"4:2026-12-01"' },
      { snapshotKey: '"3:2026-11-30"' },
      { snapshotKey: '"not-a-key"' },
    ];
    mocks.read.mockImplementation(async (identity: { key: string }) => {
      const [siteId, day] = identity.key.split(':');
      return { payload: record({ siteId: Number(siteId), day }) };
    });

    const rows = await listProfitDays('2026-12-01');

    expect(rows.map((row) => row.siteId).sort()).toEqual([3, 4]);
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });
});
