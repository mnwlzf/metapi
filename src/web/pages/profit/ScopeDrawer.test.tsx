import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import ScopeDrawer from './ScopeDrawer.js';

const OPTIONS = [
  { id: 7, label: 'mine', meta: 'anthropic', amount: 30 },
  { id: 8, label: 'other-seller', meta: undefined, amount: 120 },
  { id: 9, label: 'idle', meta: undefined, amount: null },
];

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');
}

let renderer: ReactTestRenderer | null = null;

async function mount(selected: number[] = [], onConfirm = vi.fn()) {
  await act(async () => {
    renderer = create(
      <ScopeDrawer
        title="选择归属分组"
        triggerLabel="选择分组"
        options={OPTIONS}
        selected={selected}
        onConfirm={onConfirm}
        emptyText="该平台暂无分组"
        searchPlaceholder="搜索分组"
        isMobile={false}
        placeholder="未选择"
      />,
    );
  });
  return onConfirm;
}

async function open() {
  const trigger = renderer!.root.findAllByType('button')[0];
  await act(async () => { trigger.props.onClick(); });
}

function body(): string {
  return textOf(renderer!.root);
}

function checkbox(label: string) {
  return renderer!.root.findAllByProps({ 'aria-label': label })[0];
}

function buttonByText(label: string) {
  return renderer!.root.findAllByType('button').find((node) => textOf(node) === label);
}

afterEach(() => {
  if (renderer) act(() => renderer!.unmount());
  renderer = null;
  vi.restoreAllMocks();
});

describe('scope drawer', () => {
  it('finds a group by its numeric ID', async () => {
    await mount();
    await open();
    const input = renderer!.root.findByProps({ 'aria-label': '搜索分组' });
    await act(async () => input.props.onChange({ target: { value: '9' } }));
    expect(body()).toContain('idle');
    expect(checkbox('mine 选择归属分组')).toBeUndefined();
    expect(body()).toContain('1 / 3');
  });
  it('shows the committed count on the trigger', async () => {
    await mount([7, 8]);
    expect(body()).toBe('选择分组2 已选');
  });

  it('falls back to the placeholder when nothing is selected', async () => {
    await mount([]);
    expect(body()).toContain('未选择');
  });

  it('opens a drawer listing every option with its spend', async () => {
    await mount();
    await open();
    const text = body();
    expect(text).toContain('选择归属分组');
    expect(text).toContain('$30.00');
    expect(text).toContain('$120.00');
    expect(text).toContain('3 / 3');
  });

  it('sorts by spend by default so the money-carrying rows come first', async () => {
    await mount();
    await open();
    const order = renderer!.root.findAll((node) => (
      typeof node.props?.className === 'string' && node.props.className.startsWith('profit-drawer-row')
    )).map((node) => textOf(node));
    expect(order[0]).toContain('other-seller');
    expect(order[1]).toContain('mine');
    expect(order[2]).toContain('idle');
  });

  it('sorts by name when asked', async () => {
    await mount();
    await open();
    const select = renderer!.root.findAllByType('select')[0];
    await act(async () => { select.props.onChange({ target: { value: 'name' } }); });
    const order = renderer!.root.findAll((node) => (
      typeof node.props?.className === 'string' && node.props.className.startsWith('profit-drawer-row')
    )).map((node) => textOf(node));
    expect(order[0]).toContain('idle');
    expect(order[1]).toContain('mine');
    expect(order[2]).toContain('other-seller');
  });

  it('filters by label or secondary text', async () => {
    await mount();
    await open();
    const search = renderer!.root.findAllByType('input')[0];
    await act(async () => { search.props.onChange({ target: { value: 'anthropic' } }); });
    expect(body()).toContain('1 / 3');
    expect(checkbox('other-seller 选择归属分组')).toBeUndefined();
  });

  it('selects only the filtered rows when using the bulk action', async () => {
    await mount();
    await open();
    const search = renderer!.root.findAllByType('input')[0];
    await act(async () => { search.props.onChange({ target: { value: 'mine' } }); });
    await act(async () => { buttonByText('全选当前结果')!.props.onClick(); });

    // Only the matching option joins the draft.
    expect(body()).toContain('已选 1');
    expect(buttonByText('全选当前结果')).toBeTruthy();
  });

  it('keeps the selection as a draft until confirmed', async () => {
    const onConfirm = await mount([7]);
    await open();

    await act(async () => { checkbox('other-seller 选择归属分组').props.onChange(); });
    // Ticking a row must not write the scope yet.
    expect(onConfirm).not.toHaveBeenCalled();
    expect(body()).toContain('已选 2');

    await act(async () => { buttonByText('确定')!.props.onClick(); });
    expect(onConfirm).toHaveBeenCalledWith([7, 8]);
    // Confirming closes the drawer.
    expect(renderer!.root.findAllByProps({ className: 'profit-drawer' })).toHaveLength(0);
  });

  it('discards the draft on cancel', async () => {
    const onConfirm = await mount([7]);
    await open();

    await act(async () => { checkbox('other-seller 选择归属分组').props.onChange(); });
    await act(async () => { buttonByText('取消')!.props.onClick(); });

    expect(onConfirm).not.toHaveBeenCalled();
    expect(renderer!.root.findAllByProps({ className: 'profit-drawer' })).toHaveLength(0);
  });

  it('totals the draft so the selection can be judged before committing', async () => {
    await mount([7]);
    await open();
    await act(async () => { checkbox('other-seller 选择归属分组').props.onChange(); });
    expect(body()).toContain('合计 $150.00');
  });

  it('closes on Escape without applying', async () => {
    const onConfirm = await mount([7]);
    await open();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(renderer!.root.findAllByProps({ className: 'profit-drawer' })).toHaveLength(0);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('closes when the backdrop itself is pressed', async () => {
    await mount([7]);
    await open();
    const backdrop = renderer!.root.findAll((node) => node.props?.className === 'profit-drawer-backdrop')[0];
    const fake = {};
    await act(async () => { backdrop.props.onMouseDown({ target: fake, currentTarget: fake }); });
    expect(renderer!.root.findAllByProps({ className: 'profit-drawer' })).toHaveLength(0);
  });

  it('explains an empty list instead of showing a blank drawer', async () => {
    await act(async () => {
      renderer = create(
        <ScopeDrawer
          title="选择归属分组"
          triggerLabel="选择分组"
          options={[]}
          selected={[]}
          onConfirm={vi.fn()}
          emptyText="未配置下游数据库，暂无分组"
          searchPlaceholder="搜索分组"
          isMobile={false}
        />,
      );
    });
    await open();
    expect(body()).toContain('未配置下游数据库，暂无分组');
  });
});
