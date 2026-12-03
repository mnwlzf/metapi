import type { ProfitGroupOption, ProfitGroupRow } from '../../../server/shared/profit.js';

export type ProfitWorkspaceGroup = ProfitGroupRow & {
  platform: string | null;
  status: string | null;
  catalogued: boolean;
};

/** Union the live catalog, historical usage and standing rules. No group vanishes on a quiet day. */
export function mergeProfitGroups(
  catalog: ProfitGroupOption[], rows: ProfitGroupRow[], selected: number[], excluded: number[],
): ProfitWorkspaceGroup[] {
  const byId = new Map<number, ProfitWorkspaceGroup>();
  for (const row of rows) byId.set(row.groupId, { ...row, platform: null, status: null, catalogued: false });
  for (const group of catalog) {
    const existing = byId.get(group.groupId);
    byId.set(group.groupId, {
      groupId: group.groupId, downstream: 0, revenue: 0, requests: 0,
      selected: false, excluded: false, ...existing,
      // The catalog owns current names; usage owns historical amounts.
      groupName: group.name, platform: group.platform, status: group.status, catalogued: true,
    });
  }
  for (const id of [...selected, ...excluded]) {
    if (!byId.has(id)) byId.set(id, {
      groupId: id, groupName: `#${id}`, downstream: 0, revenue: 0, requests: 0,
      selected: false, excluded: false, platform: null, status: null, catalogued: false,
    });
  }
  const owned = new Set(selected);
  const excludedIds = new Set(excluded);
  return [...byId.values()].map((row) => ({
    ...row, selected: owned.has(row.groupId), excluded: excludedIds.has(row.groupId),
  }));
}
