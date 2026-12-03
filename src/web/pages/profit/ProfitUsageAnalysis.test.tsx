import { afterEach, describe, expect, it } from 'vitest';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import type { ProfitOverview } from '../../../server/shared/profit.js';
import { buildProfitAnalytics } from '../../../server/services/profitAnalytics.js';
import ProfitUsageAnalysis from './ProfitUsageAnalysis.js';

function text(node: ReactTestInstance): string { return node.children.map((child) => typeof child === 'string' ? child : text(child)).join(''); }
const analytics = buildProfitAnalytics([{
  groupId: 7, groupName: 'mine', userId: 1, userName: 'alice', downstream: 10, requests: 2,
  usage: { model: 'model-a', hour: 9, billingType: 0, metrics: { inputTokens: 100, outputTokens: 50,
    cacheReadTokens: 100, cacheCreationTokens: 0, listAmount: 20, durationMs: 2000, durationSamples: 1, firstTokenMs: 0, firstTokenSamples: 0 } },
}], [7], [], []);
const overview = { day: '2026-12-02', timeZone: 'Asia/Shanghai', groups: [{ groupId: 7, groupName: 'mine' }], filters: { groupIds: [7] }, downstream: { source: 'live' }, analytics } as ProfitOverview;
let renderer: ReactTestRenderer | null = null;
function mount(mobile: boolean, data = overview) { act(() => { renderer = create(<ProfitUsageAnalysis data={data} isMobile={mobile} />); }); }
function button(label: string) { return renderer!.root.findAllByType('button').find((node) => text(node) === label)!; }
afterEach(() => { if (renderer) act(() => renderer!.unmount()); renderer = null; });

describe('profit usage analysis', () => {
  it.each([false, true])('shows model/user contributions, resource definitions and weighted timing (mobile=%s)', (mobile) => {
    mount(mobile);
    expect(text(renderer!.root)).toContain('model-a');
    expect(text(renderer!.root)).toContain('50.0%');
    expect(renderer!.root.findAllByProps({ className: 'pa-hour-column' })).toHaveLength(24);
    act(() => button('分组贡献').props.onClick());
    expect(text(renderer!.root)).toContain('mine');
    act(() => button('用户贡献').props.onClick());
    expect(text(renderer!.root)).toContain('alice');
    act(() => button('资源与计费').props.onClick());
    expect(text(renderer!.root)).toContain('余额消费');
    expect(text(renderer!.root)).toContain('2.00s');
    expect(text(renderer!.root)).toContain('均不代表现金实收');
    expect(text(renderer!.root)).not.toContain('NaN');
  });

  it('explains legacy archive gaps instead of displaying fabricated zero metrics', () => {
    mount(false, { ...overview, analytics: null, downstream: { ...overview.downstream, source: 'archive' } });
    expect(text(renderer!.root)).toContain('该历史归档未采集模型与时段维度');
    expect(renderer!.root.findAllByProps({ className: 'pa-kpis' })).toHaveLength(0);
  });
});
