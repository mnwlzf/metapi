import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import ProfitGroupWorkspace from './ProfitGroupWorkspace.js';
import { mergeProfitGroups } from './profitGroups.js';

let renderer: ReactTestRenderer | null = null;
const change = vi.fn();
const retry = vi.fn();
const selected = [1, 2, 99];
const groups = mergeProfitGroups(Array.from({ length: 26 }, (_, index) => ({
  groupId: index + 1, name: `group-${String(index + 1).padStart(2, '0')}`, platform: 'openai', status: 'active',
})), [], selected, [2]);
function text(node: ReactTestInstance): string {
  return node.children.map((child) => typeof child === 'string' ? child : text(child)).join('');
}
function button(label: string) { return renderer!.root.findAllByType('button').find((node) => text(node) === label)!; }
function mount(mobile = false, catalogStatus: 'ok' | 'error' = 'ok') {
  act(() => { renderer = create(<MemoryRouter><ProfitGroupWorkspace groups={groups} selected={selected} total={0}
    isMobile={mobile} saving={false} usageAvailable catalogStatus={catalogStatus} onRetryCatalog={retry} onChange={change} /></MemoryRouter>); });
}
afterEach(() => { if (renderer) act(() => renderer!.unmount()); renderer = null; vi.clearAllMocks(); });

describe('group ownership interactions', () => {
  it.each([false, true])('makes no-usage groups searchable and selectable by ID (mobile=%s)', (mobile) => {
    mount(mobile);
    const input = renderer!.root.findByProps({ 'aria-label': '搜索分组' });
    act(() => input.props.onChange({ target: { value: '26' } }));
    expect(text(renderer!.root)).toContain('group-26');
    const toggle = renderer!.root.findAllByType('input').find((node) => node.props['aria-label'] === 'group-26 归属')!;
    act(() => toggle.props.onChange());
    expect(change).toHaveBeenCalledWith([1, 2, 26, 99]);
  });

  it('paginates the complete catalog and applies bulk actions to all matching results, preserving other selections', () => {
    mount();
    expect(renderer!.root.findAllByType('tbody')[0].findAllByType('tr')).toHaveLength(12);
    act(() => button('下一页').props.onClick());
    expect(text(renderer!.root)).toContain('13–24 / 27');
    act(() => renderer!.root.findByProps({ 'aria-label': '搜索分组' }).props.onChange({ target: { value: 'openai' } }));
    expect(text(renderer!.root)).toContain('1–12 / 26');
    act(() => button('归属当前结果').props.onClick());
    expect(change).toHaveBeenLastCalledWith([...Array.from({ length: 26 }, (_, index) => index + 1), 99]);
    act(() => button('移出当前结果').props.onClick());
    expect(change).toHaveBeenLastCalledWith([99]);
  });

  it('distinguishes quiet groups and exclusions and offers a retry when the catalog fails', () => {
    mount(false, 'error');
    expect(text(renderer!.root)).toContain('分组目录读取失败');
    act(() => button('重新读取').props.onClick());
    expect(retry).toHaveBeenCalled();
    act(() => renderer!.root.findByProps({ 'aria-label': '分组显示范围' }).props.onChange({ target: { value: 'excluded' } }));
    expect(renderer!.root.findAllByType('tbody')[0].findAllByType('tr')).toHaveLength(1);
    expect(text(renderer!.root)).toContain('group-02');
    expect(text(renderer!.root)).toContain('整组排除');
  });
});
