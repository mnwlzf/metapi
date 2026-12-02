import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProfitExclusion, ProfitExclusionWorkspace } from '../../../server/shared/profit.js';
import ExclusionPanel from './ExclusionPanel.js';

const mocks = vi.hoisted(() => ({
  workspace: vi.fn(),
  save: vi.fn(),
  mobile: false,
}));

vi.mock('../../api.js', () => ({
  api: {
    getProfitExclusions: mocks.workspace,
    saveProfitExclusions: mocks.save,
  },
}));
vi.mock('../../components/useIsMobile.js', () => ({ useIsMobile: () => mocks.mobile }));

function workspace(overrides: Partial<ProfitExclusionWorkspace> = {}): ProfitExclusionWorkspace {
  return {
    status: 'ok',
    groupIds: [7],
    exclusions: [{ groupId: 7, userId: 5 }],
    excludedGroupIds: [],
    truncated: false,
    // Group 11 has no usage today and still has to be configurable.
    groups: [
      { groupId: 7, name: 'mine', platform: 'new-api', status: 'active' },
      { groupId: 11, name: 'quiet', platform: null, status: null },
    ],
    users: [
      { userId: 5, name: 'me', email: 'me@example.com' },
      { userId: 6, name: 'other', email: null },
    ],
    ...overrides,
  };
}

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');
}

let renderer: ReactTestRenderer | null = null;
let queryClient: QueryClient;

async function mount() {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    renderer = create(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/profit/exclusions']}>
          <ExclusionPanel />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  // Let the workspace query settle and the default group be picked.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

function bodyText(): string {
  return textOf(renderer!.root);
}

function checkbox(label: string) {
  return renderer!.root.findAllByType('input')
    .find((node) => node.props.type === 'checkbox' && node.props['aria-label'] === label);
}

beforeEach(() => {
  mocks.mobile = false;
  mocks.workspace.mockResolvedValue(workspace());
  mocks.save.mockImplementation(async (pairs: ProfitExclusion[], excludedGroupIds: number[] = []) => {
    const saved = { groupIds: [7], exclusions: pairs, excludedGroupIds };
    mocks.workspace.mockResolvedValue(workspace(saved));
    return saved;
  });
});

afterEach(() => {
  if (renderer) act(() => renderer!.unmount());
  renderer = null;
  vi.clearAllMocks();
});

describe('exclusion config page', () => {
  it('lists every platform group, including one with no usage today', async () => {
    await mount();

    expect(bodyText()).toContain('mine');
    expect(bodyText()).toContain('quiet');
    expect(bodyText()).toContain('已归属');
    expect(bodyText()).toContain('未归属');
  });

  it('saves a pair as soon as a user is toggled', async () => {
    await mount();

    const target = checkbox('other 不计入');
    expect(target).toBeDefined();
    await act(async () => { target!.props.onChange(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(mocks.save).toHaveBeenCalledWith([
      { groupId: 7, userId: 5 },
      { groupId: 7, userId: 6 },
    ]);
  });

  it('removes the pair again when the same user is toggled back', async () => {
    await mount();

    const target = checkbox('me 不计入');
    await act(async () => { target!.props.onChange(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(mocks.save).toHaveBeenCalledWith([]);
  });

  it('accepts a user id the catalog does not know, so a fresh user can be excluded up front', async () => {
    await mount();

    const input = renderer!.root.findAllByType('input').find((node) => node.props['aria-label'] === '用户 ID');
    expect(input).toBeDefined();
    await act(async () => { input!.props.onChange({ target: { value: '99' } }); });
    const add = renderer!.root.findAllByType('button').find((node) => textOf(node) === '添加');
    await act(async () => { add!.props.onClick(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(mocks.save).toHaveBeenCalledWith([
      { groupId: 7, userId: 5 },
      { groupId: 7, userId: 99 },
    ]);
  });

  it('keeps a group that left the platform catalog configurable', async () => {
    mocks.workspace.mockResolvedValue(workspace({
      groups: [{ groupId: 7, name: 'mine', platform: null, status: null }],
      users: [],
      exclusions: [{ groupId: 12, userId: 4 }],
    }));

    await mount();

    // The saved pair outlives its group, so the group stays listed and selected.
    expect(bodyText()).toContain('#12');
    expect(bodyText()).toContain('目录外');
    expect(bodyText()).toContain('#4');
  });

  it('explains the missing connection instead of pretending to have groups', async () => {
    mocks.workspace.mockResolvedValue({
      status: 'unconfigured',
      groups: [],
      users: [],
      truncated: false,
      groupIds: [],
      exclusions: [],
      excludedGroupIds: [],
    });

    await mount();

    expect(bodyText()).toContain('还没有连接下游数据库');
    expect(bodyText()).toContain('去配置连接');
  });

  it.each([false, true])('saves whole-group exclusions and restores preserved user rules (mobile=%s)', async (mobile) => {
    mocks.mobile = mobile;
    await mount();
    await act(async () => { checkbox('整组不计入收入')!.props.onChange(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(mocks.save).toHaveBeenLastCalledWith([{ groupId: 7, userId: 5 }], [7]);
    expect(checkbox('other 不计入')!.props).toMatchObject({ checked: true, disabled: true });
    await act(async () => { checkbox('other 不计入')!.props.onChange(); });
    expect(mocks.save).toHaveBeenCalledTimes(1);
    await act(async () => { checkbox('整组不计入收入')!.props.onChange(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(mocks.save).toHaveBeenLastCalledWith([{ groupId: 7, userId: 5 }], []);
    expect(checkbox('me 不计入')!.props).toMatchObject({ checked: true, disabled: false });
    expect(checkbox('other 不计入')!.props).toMatchObject({ checked: false, disabled: false });
  });

  it('rolls back the whole-group toggle on save failure', async () => {
    mocks.save.mockRejectedValue(new Error('保存失败，请重试'));
    await mount();
    await act(async () => { checkbox('整组不计入收入')!.props.onChange(); });
    expect(checkbox('整组不计入收入')!.props.checked).toBe(false);
    expect(checkbox('other 不计入')!.props.disabled).toBe(false);
    expect(checkbox('me 不计入')!.props.checked).toBe(true);
    expect(bodyText()).toContain('保存失败，请重试');
  });

  it('keeps a whole-group rule configurable after its group leaves the catalog', async () => {
    mocks.workspace.mockResolvedValue(workspace({ groups: [], exclusions: [], excludedGroupIds: [12] }));
    await mount();
    expect(bodyText()).toContain('#12');
    expect(bodyText()).toContain('整组排除');
    expect(checkbox('整组不计入收入')!.props.checked).toBe(true);
  });
});
