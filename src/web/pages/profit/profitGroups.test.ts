import { describe, expect, it } from 'vitest';
import { mergeProfitGroups } from './profitGroups.js';

describe('complete profit group workspace', () => {
  it('unions catalog, historical usage, saved ownership and exclusions without dropping quiet groups', () => {
    const result = mergeProfitGroups([
      { groupId: 7, name: 'current name', platform: 'openai', status: 'active' },
      { groupId: 11, name: 'quiet', platform: 'anthropic', status: 'disabled' },
    ], [
      { groupId: 7, groupName: 'old name', downstream: 5, revenue: 5, requests: 1, selected: true, excluded: false },
      { groupId: 12, groupName: 'deleted', downstream: 2, revenue: 0, requests: 1, selected: false, excluded: false },
    ], [7, 99], [11, 100]);
    expect(result.map((group) => group.groupId).sort((a, b) => a - b)).toEqual([7, 11, 12, 99, 100]);
    expect(result.find((group) => group.groupId === 7)).toMatchObject({ groupName: 'current name', revenue: 5, catalogued: true });
    expect(result.find((group) => group.groupId === 11)).toMatchObject({ downstream: 0, requests: 0, excluded: true });
    expect(result.find((group) => group.groupId === 99)).toMatchObject({ selected: true, catalogued: false });
    expect(result.find((group) => group.groupId === 12)?.groupName).toBe('deleted');
  });
});
