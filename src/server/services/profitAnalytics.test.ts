import { describe, expect, it } from 'vitest';
import type { ProfitDayGrainRow } from './profitDayStore.js';
import { buildProfitAnalytics } from './profitAnalytics.js';

function row(groupId: number, userId: number, amount: number, model: string, hour: number, billingType = 0): ProfitDayGrainRow {
  return {
    groupId, groupName: `g${groupId}`, userId, userName: `u${userId}`, downstream: amount, requests: 2,
    usage: { model, hour, billingType, metrics: {
      inputTokens: 100, outputTokens: 50, cacheCreationTokens: 20, cacheReadTokens: 30, listAmount: amount * 2,
      durationMs: 1000, durationSamples: 1, firstTokenMs: 100, firstTokenSamples: 1,
    } },
  };
}

describe('profit analytics accounting', () => {
  const rows = [
    row(7, 1, 10, 'model-a', 9), // Own use in a mixed group.
    row(7, 2, 20, 'model-a', 9), // Paying user in that group.
    row(8, 1, 5, 'model-b', 10, 1), // Same user, paying in another group.
    row(9, 3, 8, 'model-c', 10), // Internal group, all excluded.
    row(10, 4, 99, 'outside', 11), // Another seller.
  ];
  it('reconciles model, user, group and hourly revenue while retaining internal resource usage', () => {
    const result = buildProfitAnalytics(rows, [7, 8, 9], [{ groupId: 7, userId: 1 }, { groupId: 9, userId: 3 }], [9])!;
    expect(result.totals).toMatchObject({ downstream: 43, revenue: 25, requests: 8, includedRequests: 4,
      inputTokens: 400, listAmount: 86, balanceAmount: 20, subscriptionAmount: 5 });
    for (const dimensions of [result.models, result.users, result.groups, result.hours]) {
      expect(dimensions.reduce((sum, item) => sum + item.revenue, 0)).toBe(25);
      expect(dimensions.reduce((sum, item) => sum + item.requests, 0)).toBe(8);
      expect(dimensions.reduce((sum, item) => sum + item.cacheReadTokens, 0)).toBe(120);
    }
    expect(result.activeUsers).toBe(3);
    expect(result.includedUsers).toBe(2);
    expect(result.users.find((user) => user.userId === 1)).toMatchObject({ revenue: 5, downstream: 15, groups: 2 });
    expect(result.models.find((model) => model.model === 'model-a')).toMatchObject({ users: 2, revenue: 20 });
    expect(result.models.find((model) => model.model === 'model-c')).toMatchObject({ revenue: 0, inputTokens: 100 });
    expect(result.models.some((model) => model.model === 'outside')).toBe(false);
    expect(result.groups.find((group) => group.groupId === 7)).toMatchObject({ users: 2, models: 1 });
    expect(result.hours).toHaveLength(24);
    expect(result.hours[9]).toMatchObject({ downstream: 30, revenue: 20, requests: 4 });
    expect(result.hours[0].requests).toBe(0);
    expect(result.topModelShare).toBe(0.8);
  });

  it('combines response sums and real sample counts, preserving missing observations', () => {
    const second = row(7, 2, 20, 'model-a', 9);
    second.usage!.metrics.durationMs = 9000;
    second.usage!.metrics.durationSamples = 3;
    second.usage!.metrics.firstTokenMs = 0;
    second.usage!.metrics.firstTokenSamples = 0;
    const result = buildProfitAnalytics([rows[0], second], [7], [], [])!;
    expect(result.totals.durationMs / result.totals.durationSamples).toBe(2500);
    expect(result.totals.firstTokenMs / result.totals.firstTokenSamples).toBe(100);
  });

  it('does not fabricate analytics for old archives or an undeclared scope', () => {
    const legacy = { ...rows[0], usage: undefined };
    expect(buildProfitAnalytics([legacy], [7], [], [])).toBeNull();
    expect(buildProfitAnalytics(rows, [], [], [])).toBeNull();
    expect(buildProfitAnalytics([], [7], [], [])!.totals.requests).toBe(0);
  });

  it('handles full exclusion, unknown billing types and zero amounts without invalid ratios', () => {
    const unknown = row(7, 2, 20, 'model-a', 9, 2);
    expect(buildProfitAnalytics([unknown], [7], [], [])!.totals.otherBillingAmount).toBe(20);
    const result = buildProfitAnalytics([unknown], [7], [], [7])!;
    expect(result.totals).toMatchObject({ revenue: 0, downstream: 20, requests: 2, includedRequests: 0 });
    expect(result.topModelShare).toBeNull();
    expect(result.topFiveUserShare).toBeNull();
    expect(buildProfitAnalytics([row(7, 2, 0, 'free', 1)], [7], [], [])!.activeUsers).toBe(1);
  });
});
