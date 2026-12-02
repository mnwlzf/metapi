import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  stored: undefined as string | undefined,
  upsert: vi.fn(),
}));

vi.mock('../db/index.js', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          get: async () => (mocks.stored === undefined ? undefined : { value: mocks.stored }),
        }),
      }),
    }),
  },
  schema: { settings: { key: 'key', value: 'value' } },
}));
vi.mock('../db/upsertSetting.js', () => ({ upsertSetting: mocks.upsert }));

import { readProfitScope, saveProfitExclusions, saveProfitScope } from './profitScopeStore.js';

describe('profit scope store — exclusions only', () => {
  beforeEach(() => {
    mocks.stored = JSON.stringify({ groupIds: [7, 9], exclusions: [{ groupId: 7, userId: 5 }] });
    mocks.upsert.mockClear();
    mocks.upsert.mockImplementation(async (_key: string, value: unknown) => {
      mocks.stored = JSON.stringify(value);
    });
  });

  it('keeps the claimed groups when only exclusions change', async () => {
    const saved = await saveProfitExclusions([{ groupId: 9, userId: 3 }]);

    expect(saved.groupIds).toEqual([7, 9]);
    expect(saved.exclusions).toEqual([{ groupId: 9, userId: 3 }]);
    expect(mocks.upsert).toHaveBeenCalledWith('profit_scope', {
      groupIds: [7, 9],
      exclusions: [{ groupId: 9, userId: 3 }],
      excludedGroupIds: [],
    });
    // The other page's decision survived the write.
    expect((await readProfitScope()).groupIds).toEqual([7, 9]);
  });

  it('normalizes pairs: dedupes, sorts and drops unusable ids', async () => {
    const saved = await saveProfitExclusions([
      { groupId: 9, userId: 2 },
      '9:2',
      { groupId: 7, userId: 8 },
      { groupId: 0, userId: 4 },
      { groupId: 7, userId: -1 },
      { groupId: 'abc', userId: 1 },
    ]);

    expect(saved.exclusions).toEqual([{ groupId: 7, userId: 8 }, { groupId: 9, userId: 2 }]);
  });

  it('clears the list without touching the groups', async () => {
    const saved = await saveProfitExclusions(undefined);

    expect(saved).toEqual({ groupIds: [7, 9], exclusions: [], excludedGroupIds: [] });
  });

  it('defaults legacy settings and normalizes whole-group rules', async () => {
    expect((await readProfitScope()).excludedGroupIds).toEqual([]);
    const saved = await saveProfitExclusions([{ groupId: 7, userId: 5 }], [9, '7', 9, 0, -1, 1.5, 'bad']);
    expect(saved.excludedGroupIds).toEqual([7, 9]);
    expect(await readProfitScope()).toEqual(saved);
  });

  it('preserves whole-group rules through pair and ownership writes, allowing an explicit clear', async () => {
    await saveProfitExclusions([{ groupId: 7, userId: 5 }], [7]);
    expect((await saveProfitExclusions([])).excludedGroupIds).toEqual([7]);
    expect(await saveProfitScope({ groupIds: [9], exclusions: [{ groupId: 9, userId: 3 }] }))
      .toEqual({ groupIds: [9], exclusions: [{ groupId: 9, userId: 3 }], excludedGroupIds: [7] });
    expect(await saveProfitExclusions([{ groupId: 9, userId: 3 }], []))
      .toEqual({ groupIds: [9], exclusions: [{ groupId: 9, userId: 3 }], excludedGroupIds: [] });
  });
});
