import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProfitDayRecord } from './profitDayStore.js';

const mocks = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));

vi.mock('./adminSnapshotStore.js', () => ({
  readAdminSnapshot: mocks.read,
  writeAdminSnapshot: mocks.write,
}));

import { readProfitDay, writeProfitDay } from './profitDayStore.js';

function record(overrides: Partial<ProfitDayRecord> = {}): ProfitDayRecord {
  return {
    day: '2026-12-01',
    timeZone: 'Asia/Shanghai',
    final: true,
    capturedAt: '2026-12-02T00:10:00.000Z',
    rows: [{ groupId: 7, groupName: 'mine', userId: 9, userName: 'u9', downstream: 12, requests: 120 }],
    upstream: { amount: 5, sites: [{ siteId: 1, siteName: 's1', amount: 5, status: 'settled' }] },
    ...overrides,
  };
}

describe('profit day store', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('keeps a day longer than any downstream retention window', async () => {
    await writeProfitDay(record());

    const [identity, envelope] = mocks.write.mock.calls[0];
    expect(identity).toEqual({ namespace: 'profit-day', key: '2026-12-01' });
    const retainedDays = (Date.parse(envelope.expiresAt) - Date.parse(envelope.generatedAt)) / 86_400_000;
    expect(retainedDays).toBeGreaterThan(300);
    expect(envelope.staleUntil).toBe(envelope.expiresAt);
  });

  it('stores the group × user grain, not just a total', async () => {
    await writeProfitDay(record());

    const payload = mocks.write.mock.calls[0][1].payload as ProfitDayRecord;
    // Keeping the grain is what lets a scope chosen later still be applied to a
    // day whose logs the platform has already deleted.
    expect(payload.rows).toHaveLength(1);
    expect(payload.rows[0]).toMatchObject({ groupId: 7, userId: 9, downstream: 12 });
    expect(payload.upstream.sites[0]).toMatchObject({ siteId: 1, amount: 5 });
  });

  it('reads back only a record for the requested day', async () => {
    mocks.read.mockResolvedValue({ payload: record() });
    await expect(readProfitDay('2026-12-01')).resolves.toMatchObject({ day: '2026-12-01' });

    mocks.read.mockResolvedValue({ payload: record({ day: '2026-11-30' }) });
    await expect(readProfitDay('2026-12-01')).resolves.toBeNull();

    mocks.read.mockResolvedValue({ payload: record({ rows: undefined as unknown as [] }) });
    await expect(readProfitDay('2026-12-01')).resolves.toBeNull();

    mocks.read.mockResolvedValue(null);
    await expect(readProfitDay('2026-12-01')).resolves.toBeNull();
  });
});
