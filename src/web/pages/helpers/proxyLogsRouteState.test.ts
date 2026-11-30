import { describe, expect, it } from 'vitest';
import { buildProxyLogsRouteSearch, readProxyLogsRouteState } from './proxyLogsHelpers.js';

describe('proxy log category route state', () => {
  it('preserves category alongside the other filters on refresh', () => {
    const state = readProxyLogsRouteState('?brand=Moonshot&siteId=2&model=kimi-k2.5&page=3');
    expect(state).toMatchObject({ brand: 'Moonshot', siteId: 2, model: 'kimi-k2.5', page: 3 });
    const restored = readProxyLogsRouteState(buildProxyLogsRouteSearch(state));
    expect(restored).toEqual(state);
  });

  it('omits an empty category when clearing filters', () => {
    const state = readProxyLogsRouteState('');
    expect(state.brand).toBe('');
    expect(buildProxyLogsRouteSearch(state)).toBe('');
  });
});
