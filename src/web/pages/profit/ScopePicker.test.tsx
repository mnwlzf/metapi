import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import ScopePicker from './ScopePicker.js';

const OPTIONS = [
  { id: 7, label: 'mine', meta: 'anthropic', amount: 30 },
  { id: 8, label: 'other-seller', meta: undefined, amount: 20 },
  { id: 9, label: 'idle', meta: undefined, amount: null },
];

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');
}

let renderer: ReactTestRenderer | null = null;

async function mount(selected: number[] = [], onChange = vi.fn()) {
  await act(async () => {
    renderer = create(
      <ScopePicker
        label="选择分组"
        options={OPTIONS}
        selected={selected}
        onChange={onChange}
        emptyText="该平台暂无分组"
        searchPlaceholder="搜索分组"
        placeholder="未选择"
      />,
    );
  });
  return onChange;
}

async function open() {
  const trigger = renderer!.root.findAllByType('button')[0];
  await act(async () => { trigger.props.onClick(); });
}

function body(): string {
  return textOf(renderer!.root);
}

afterEach(() => {
  if (renderer) act(() => renderer!.unmount());
  renderer = null;
  vi.restoreAllMocks();
});

describe('scope picker interaction', () => {
  it('shows the current selection count on the trigger instead of hiding it', async () => {
    await mount([7, 8]);
    expect(body()).toContain('2 已选');
    // Collapsed: nothing from the list is rendered yet.
    expect(body()).not.toContain('other-seller');
  });

  it('falls back to the placeholder when nothing is selected', async () => {
    await mount([]);
    expect(body()).toContain('未选择');
  });

  it('opens a searchable list that shows the spend behind each option', async () => {
    await mount();
    await open();
    const text = body();
    expect(text).toContain('mine');
    expect(text).toContain('other-seller');
    // Money, not just names: a group should be judged by what it carries.
    expect(text).toContain('$30.00');
    expect(text).toContain('$20.00');
    expect(renderer!.root.findAllByType('input').length).toBeGreaterThan(0);
  });

  it('toggles one option without dropping the others', async () => {
    const onChange = await mount([7]);
    await open();
    const other = renderer!.root.findAllByProps({ 'aria-label': 'other-seller 选择分组' })[0];
    await act(async () => { other.props.onChange(); });
    expect(onChange).toHaveBeenCalledWith([7, 8]);
  });

  it('unticks an option that is already selected', async () => {
    const onChange = await mount([7, 8]);
    await open();
    const mine = renderer!.root.findAllByProps({ 'aria-label': 'mine 选择分组' })[0];
    await act(async () => { mine.props.onChange(); });
    expect(onChange).toHaveBeenCalledWith([8]);
  });

  it('selects every filtered option at once and clears in one click', async () => {
    const onChange = await mount();
    await open();

    const [selectAll, clear] = renderer!.root.findAllByType('button')
      .filter((node) => textOf(node) === '全选' || textOf(node) === '清空');
    await act(async () => { selectAll.props.onClick(); });
    expect(onChange).toHaveBeenLastCalledWith([7, 8, 9]);

    await act(async () => { clear.props.onClick(); });
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('filters by label or secondary text', async () => {
    await mount();
    await open();
    const search = renderer!.root.findAllByType('input')[0];
    expect(search.props['aria-label']).toBe('搜索分组');

    await act(async () => { search.props.onChange({ target: { value: 'anthropic' } }); });
    // Only the group whose meta matches stays visible.
    expect(renderer!.root.findAllByProps({ 'aria-label': 'mine 选择分组' })).toHaveLength(1);
    expect(renderer!.root.findAllByProps({ 'aria-label': 'other-seller 选择分组' })).toHaveLength(0);
  });

  it('closes on an outside click', async () => {
    await mount();
    await open();
    expect(body()).toContain('other-seller');

    await act(async () => {
      document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(body()).not.toContain('other-seller');
  });

  it('closes on Escape', async () => {
    await mount();
    await open();
    expect(body()).toContain('other-seller');

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(body()).not.toContain('other-seller');
  });

  it('closes from the done button, keeping the selection', async () => {
    const onChange = await mount([7]);
    await open();
    const done = renderer!.root.findAllByType('button').find((node) => textOf(node) === '完成');
    await act(async () => { done!.props.onClick(); });

    expect(body()).not.toContain('other-seller');
    expect(body()).toContain('1 已选');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('explains the empty state instead of rendering a blank panel', async () => {
    await act(async () => {
      renderer = create(
        <ScopePicker
          label="选择分组"
          options={[]}
          selected={[]}
          onChange={vi.fn()}
          emptyText="未配置下游数据库，暂无分组"
          searchPlaceholder="搜索分组"
        />,
      );
    });
    await open();
    expect(body()).toContain('未配置下游数据库，暂无分组');
  });
});
