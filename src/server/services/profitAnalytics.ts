import type { ProfitAnalytics, ProfitExclusion, ProfitUsageAggregate, ProfitUsageGrain } from '../shared/profit.js';

function empty(): ProfitUsageAggregate {
  return {
    downstream: 0, revenue: 0, requests: 0, includedRequests: 0,
    balanceAmount: 0, subscriptionAmount: 0, otherBillingAmount: 0,
    inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0,
    listAmount: 0, durationMs: 0, durationSamples: 0, firstTokenMs: 0, firstTokenSamples: 0,
  };
}

/** Pure read-time interpretation: exclusions change revenue, never resource usage. */
export function buildProfitAnalytics(
  rows: ProfitUsageGrain[],
  scopeIds: number[],
  exclusions: ProfitExclusion[],
  excludedGroupIds: number[],
): ProfitAnalytics | null {
  if (scopeIds.length === 0 || rows.some((row) => !row.usage)) return null;
  const scope = new Set(scopeIds);
  const excludedGroups = new Set(excludedGroupIds);
  const excludedPairs = new Set(exclusions.map((pair) => `${pair.groupId}:${pair.userId}`));
  const totals = empty();
  const models = new Map<string, ProfitUsageAggregate & { model: string; userIds: Set<number> }>();
  const groups = new Map<number, ProfitUsageAggregate & { groupId: number; userIds: Set<number>; modelIds: Set<string> }>();
  const hours = Array.from({ length: 24 }, (_, hour) => ({ ...empty(), hour }));
  const users = new Map<number, ProfitUsageAggregate & { userId: number; userName: string; groupIds: Set<number> }>();

  for (const row of rows) {
    if (row.groupId === null || !scope.has(row.groupId) || !row.usage) continue;
    const { model, hour, billingType, metrics } = row.usage;
    const included = !excludedGroups.has(row.groupId) && !excludedPairs.has(`${row.groupId}:${row.userId}`);
    const modelRow = models.get(model) ?? { ...empty(), model, userIds: new Set<number>() };
    const user = users.get(row.userId) ?? { ...empty(), userId: row.userId, userName: row.userName, groupIds: new Set<number>() };
    const group = groups.get(row.groupId) ?? { ...empty(), groupId: row.groupId, userIds: new Set<number>(), modelIds: new Set<string>() };
    const hourRow = hours[hour];
    const targets: ProfitUsageAggregate[] = [totals, modelRow, user, group];
    if (hourRow) targets.push(hourRow);
    for (const target of targets) {
      target.downstream += row.downstream;
      target.requests += row.requests;
      if (included) {
        target.revenue += row.downstream;
        target.includedRequests += row.requests;
        if (billingType === 0) target.balanceAmount += row.downstream;
        else if (billingType === 1) target.subscriptionAmount += row.downstream;
        else target.otherBillingAmount += row.downstream;
      }
      for (const key of Object.keys(metrics) as Array<keyof typeof metrics>) target[key] += metrics[key];
    }
    modelRow.userIds.add(row.userId);
    user.groupIds.add(row.groupId);
    group.userIds.add(row.userId);
    group.modelIds.add(model);
    models.set(model, modelRow);
    users.set(row.userId, user);
    groups.set(row.groupId, group);
  }

  const modelRows = [...models.values()].map(({ userIds, ...row }) => ({ ...row, users: userIds.size }))
    .sort((a, b) => b.revenue - a.revenue || b.downstream - a.downstream || a.model.localeCompare(b.model));
  const userRows = [...users.values()].map(({ groupIds, ...row }) => ({ ...row, groups: groupIds.size }))
    .sort((a, b) => b.revenue - a.revenue || b.downstream - a.downstream || a.userId - b.userId);
  return {
    totals, models: modelRows, hours, users: userRows,
    groups: [...groups.values()].map(({ userIds, modelIds, ...row }) => ({ ...row, users: userIds.size, models: modelIds.size }))
      .sort((a, b) => b.revenue - a.revenue || a.groupId - b.groupId),
    activeUsers: userRows.length,
    includedUsers: userRows.filter((row) => row.includedRequests > 0).length,
    topFiveUserShare: totals.revenue > 0 ? userRows.slice(0, 5).reduce((sum, row) => sum + row.revenue, 0) / totals.revenue : null,
    topModelShare: totals.revenue > 0 ? (modelRows[0]?.revenue ?? 0) / totals.revenue : null,
  };
}
