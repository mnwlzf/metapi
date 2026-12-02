import type { ProfitExclusionWorkspace } from '../shared/profit.js';
import { fetchDimensions } from './downstreamUsageService.js';
import { readProfitScope } from './profitScopeStore.js';

/**
 * Read side of the exclusion config page.
 *
 * Two sources, one answer: the platform catalog (every group, every user) and
 * the saved pairs. They are combined here rather than in the route so the page
 * cannot show a catalog while silently losing the saved exclusions when the
 * platform is unreachable — the pairs are local state and are always returned.
 */
export async function readExclusionWorkspace(search = ''): Promise<ProfitExclusionWorkspace> {
  const scope = await readProfitScope();
  const dimensions = await fetchDimensions(search);

  if (!dimensions.ok) {
    return {
      status: dimensions.status,
      detail: dimensions.detail,
      groups: [],
      users: [],
      truncated: false,
      groupIds: scope.groupIds,
      exclusions: scope.exclusions,
      excludedGroupIds: scope.excludedGroupIds,
    };
  }

  return {
    status: 'ok',
    groups: dimensions.dimensions.groups,
    users: dimensions.dimensions.users,
    truncated: dimensions.dimensions.truncated,
    groupIds: scope.groupIds,
    exclusions: scope.exclusions,
    excludedGroupIds: scope.excludedGroupIds,
  };
}
