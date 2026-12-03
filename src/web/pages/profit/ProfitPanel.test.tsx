import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import type { ProfitOverview } from '../../../server/shared/profit.js';
import ProfitPanel from './ProfitPanel.js';

const mocks = vi.hoisted(() => ({
  overview: vi.fn(),
  dimensions: vi.fn(),
  dbConfig: vi.fn(),
  scope: vi.fn(),
  saveScope: vi.fn(),
  archives: vi.fn(),
  archiveReport: vi.fn(),
  mobile: false,
}));

vi.mock('../../api.js', () => ({
  api: {
    getProfitOverview: mocks.overview,
    getProfitDimensions: mocks.dimensions,
    getProfitDbConfig: mocks.dbConfig,
    getProfitScope: mocks.scope,
    saveProfitScope: mocks.saveScope,
    getProfitArchives: mocks.archives,
    archiveProfitReport: mocks.archiveReport,
    saveProfitDbConfig: vi.fn(),
    clearProfitDbConfig: vi.fn(),
    testProfitDbConfig: vi.fn(),
  },
}));
vi.mock('../../components/useIsMobile.js', () => ({ useIsMobile: () => mocks.mobile }));

function overview(overrides: Partial<ProfitOverview> = {}): ProfitOverview {
  return {
    mode: 'today',
    day: '2026-12-02',
    timeZone: 'Asia/Shanghai',
    generatedAt: '2026-12-02T04:00:00.000Z',
    upstream: {
      amount: 12.5,
      sites: [{ siteId: 1, siteName: 'workbuddy', amount: 12.5, status: 'in-day', asOf: '2026-12-02T03:38:14.342Z' }],
      coverage: { total: 1, settled: 0, stale: 1, missing: 0 },
      oldestAsOf: '2026-12-02T03:38:14.342Z',
      newestAsOf: '2026-12-02T03:38:14.342Z',
    },
    downstream: { amount: 30, requests: 300, excluded: 5, excludedByUser: 0, excludedByGroup: 0, configured: true, source: 'live' },
    profit: { amount: 17.5, margin: 17.5 / 30, low: 17, high: 17.5 },
    groups: [
      { groupId: 7, groupName: 'mine', downstream: 28, revenue: 28, requests: 280, selected: true, excluded: false },
      { groupId: 9, groupName: 'other', downstream: 2, revenue: 0, requests: 20, selected: false, excluded: false },
    ],
    users: [{ groupId: 7, groupName: 'mine', userId: 5, userName: 'u5', downstream: 28, requests: 280, excluded: false, excludedByGroup: false }],
    notices: [],
    filters: { groupIds: [7], exclusions: [], excludedGroupIds: [] },
    ...overrides,
  };
}

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');
}

let renderer: ReactTestRenderer | null = null;

async function mount(path = '/profit?groupIds=7') {
  await act(async () => {
    renderer = create(<MemoryRouter initialEntries={[path]}><ProfitPanel /></MemoryRouter>);
  });
  // Flush the mount-time scope bootstrap and overview request.
  await act(async () => { await Promise.resolve(); });
}

function bodyText(): string {
  return textOf(renderer!.root);
}

function button(label: string) {
  return renderer!.root.findAllByType('button').find((node) => textOf(node) === label);
}

/** Claim checkboxes live in the group table and end with the 归属 label; the
 * per-user exclusion boxes in the users table use 计入 instead. */
function scopeCheckboxes(): ReactTestInstance[] {
  return renderer!.root.findAllByType('input')
    .filter((node) => node.props.type === 'checkbox'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].endsWith('归属'));
}

beforeEach(() => {
  mocks.mobile = false;
  mocks.overview.mockResolvedValue(overview());
  mocks.dimensions.mockResolvedValue({ status: 'ok', groups: [{ groupId: 7, name: 'mine', platform: null, status: null }], users: [], truncated: false });
  mocks.dbConfig.mockResolvedValue({ configured: true, host: 'db', port: '5432', database: 'sub2api', user: 'metapi_ro', updatedAt: null });
  mocks.scope.mockResolvedValue({ groupIds: [], exclusions: [] });
  mocks.saveScope.mockResolvedValue({ groupIds: [], exclusions: [] });
  mocks.archives.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
});

afterEach(() => {
  if (renderer) act(() => renderer!.unmount());
  renderer = null;
  vi.clearAllMocks();
});

describe('profit workspace with a shared downstream platform', () => {
  it('shows upstream, scoped downstream and the excluded remainder', async () => {
    await mount();
    const text = bodyText();
    expect(text).toContain('盈亏分析');
    expect(text).toContain('$12.50');
    expect(text).toContain('$30.00');
    expect(text).toContain('已排除其它来源');
    expect(text).toContain('workbuddy');
  });

  it('separates report review, analysis, settings, history and connection', async () => {
    await mount();
    const views = renderer!.root.findAll((node) => node.props?.role === 'tab');
    expect(views.map((node) => textOf(node.findByType('strong')))).toEqual(['盈亏日报', '用量分析', '核算设置', '历史归档', '数据连接']);
    const text = bodyText();
    expect(text).toContain('下游核算明细');
    expect(text).not.toContain('下游分组与归属');
    expect(text).toContain('上游成本明细');
    expect(scopeCheckboxes()).toHaveLength(0);
  });

  it('lets a group be claimed from the breakdown and persists the scope', async () => {
    await mount('/profit?tab=groups&groupIds=7');
    const boxes = scopeCheckboxes();
    expect(boxes.map((node) => node.props['aria-label'])).toEqual(['mine 归属', 'other 归属']);

    // The 'other' group starts unselected; ticking it claims it.
    await act(async () => { boxes[1].props.onChange(); });
    // Scope writes are debounced so a burst of clicks saves once.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });

    expect(mocks.saveScope).toHaveBeenCalledWith({ groupIds: [7, 9], exclusions: [] });
  });

  it('renders one claim box per group, and none for unowned spend', async () => {
    mocks.overview.mockResolvedValue(overview({
      groups: [
        { groupId: 7, groupName: 'mine', downstream: 28, revenue: 28, requests: 280, selected: true, excluded: false },
        { groupId: 0, groupName: '', downstream: 2, revenue: 0, requests: 20, selected: false, excluded: false },
      ],
    }));
    await mount('/profit?tab=groups&groupIds=7');

    // Spend without a group id has no owner and therefore no checkbox.
    expect(scopeCheckboxes()).toHaveLength(1);
    expect(bodyText()).toContain('未归属分组');
  });

  it('adopts the saved scope when the URL carries none', async () => {
    mocks.scope.mockResolvedValue({ groupIds: [7], exclusions: [] });
    await mount('/profit');
    await act(async () => { await Promise.resolve(); });

    expect(mocks.scope).toHaveBeenCalled();
    expect(mocks.overview).toHaveBeenCalledWith(expect.objectContaining({ groupIds: [7] }));
  });

  it('adopts saved exclusions even when the URL already pins the groups', async () => {
    // The exclusion config page writes this list; a bookmarked group link must
    // still reflect it instead of the pairs the link was created with.
    mocks.scope.mockResolvedValue({ groupIds: [7], exclusions: [{ groupId: 7, userId: 5 }] });
    await mount('/profit?groupIds=7');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(mocks.overview).toHaveBeenCalledWith(expect.objectContaining({
      groupIds: [7],
      exclusions: [{ groupId: 7, userId: 5 }],
    }));
  });

  it('asks for a scope when the platform total would include other sellers', async () => {
    mocks.overview.mockResolvedValue(overview({
      downstream: { amount: null, requests: null, excluded: 0, excludedByUser: 0, excludedByGroup: 0, configured: true, source: 'live' },
      notices: [{ code: 'downstream-scope-required', level: 'warning' }],
      filters: { groupIds: [], exclusions: [], excludedGroupIds: [] },
    }));
    await mount('/profit');
    expect(bodyText()).toContain('尚未选择归属分组');
  });

  it('offers a single five-field connection form, not a per-site list', async () => {
    await mount('/profit?tab=connection');
    const text = bodyText();
    expect(text).toContain('下游平台连接');
    expect(text).toContain('已配置');
    expect(text).toContain('需要 PostgreSQL 只读账号');
    // Credentials are separate fields; the password is never rendered back.
    const labels = renderer!.root.findAllByType('input').map((node) => node.props['aria-label']);
    expect(labels).toEqual(expect.arrayContaining(['主机', '端口', '数据库', '用户名', '密码']));
    expect(renderer!.root.findAllByType('input').some((node) => node.props.value === 'metapi_ro')).toBe(true);
  });

  it('keeps large ownership controls out of daily report review', async () => {
    // A real scope can hold hundreds of users; one chip each buried the page.
    await mount('/profit?groupIds=7,9,11,13,15,17,19,21');
    const chips = renderer!.root.findAllByType('button')
      .filter((node) => String(node.props.className || '').includes('profit-chip'));
    expect(chips).toHaveLength(0);
    expect(scopeCheckboxes()).toHaveLength(0);
  });

  it('places ownership and exclusion management in the settings view', async () => {
    await mount('/profit?tab=groups&groupIds=7');
    expect(bodyText()).toContain('整组与用户排除配置');
    expect(bodyText()).toContain('修改仅影响未归档日报');
    expect(scopeCheckboxes()).toHaveLength(2);
  });

  it('excludes a user from one group only, persisting the pair', async () => {
    await mount('/profit?tab=users&groupIds=7');

    const toggle = renderer!.root.findAllByProps({ 'aria-label': 'mine u5 计入' })[0];
    expect(toggle).toBeTruthy();
    await act(async () => { toggle.props.onChange(); });

    // The exclusion is a group × user pair, not a bare user id.
    expect(mocks.saveScope).toHaveBeenCalledWith({
      groupIds: [7],
      exclusions: [{ groupId: 7, userId: 5 }],
    });
  });

  it.each([false, true])('shows whole-group exclusions without allowing user restoration (mobile=%s)', async (mobile) => {
    mocks.mobile = mobile;
    const data = overview();
    data.downstream = { ...data.downstream, amount: 0, requests: 0, excludedByGroup: 28 };
    data.groups[0].excluded = true;
    data.groups[0].revenue = 0;
    data.users[0] = { ...data.users[0], excluded: true, excludedByGroup: true };
    data.filters.excludedGroupIds = [7];
    mocks.overview.mockResolvedValue(data);
    await mount('/profit?view=settings&groupIds=7');
    expect(bodyText()).toContain('整组排除');
    const userToggles = renderer!.root.findAllByType('input')
      .filter((node) => node.props.type === 'checkbox' && node.props.disabled);
    expect(userToggles).toHaveLength(1);
    expect(userToggles[0].props.checked).toBe(false);
    const subtotal = renderer!.root.findAll((node) => node.type === (mobile ? 'h4' : 'summary'));
    expect(subtotal.some((node) => textOf(node).includes('$0.00'))).toBe(true);
    const configLink = renderer!.root.findAllByType('a').find((node) => node.props.href === '/profit/exclusions');
    expect(configLink).toBeTruthy();
  });

  it('shows an error banner when the overview request fails, and can retry', async () => {
    mocks.overview.mockRejectedValueOnce(new Error('boom'));
    await mount();
    expect(bodyText()).toContain('boom');
    expect(button('重试')).toBeTruthy();
  });

  it('shows catalog groups without spend and keeps ownership writes independent of exclusion rules', async () => {
    mocks.dimensions.mockResolvedValue({ status: 'ok', groups: [
      { groupId: 7, name: 'mine', platform: 'openai', status: 'active' },
      { groupId: 11, name: 'quiet', platform: 'anthropic', status: 'active' },
    ], users: [], truncated: false });
    await mount('/profit?view=settings&groupIds=7');
    const box = scopeCheckboxes().find((node) => node.props['aria-label'] === 'quiet 归属');
    expect(box).toBeTruthy();
    await act(async () => box!.props.onChange());
    expect(mocks.saveScope).toHaveBeenCalledWith({ groupIds: [7, 11], exclusions: [] });
  });

  it('makes failed scope writes visible and retries the current preview', async () => {
    mocks.saveScope.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ groupIds: [7, 9], exclusions: [] });
    await mount('/profit?view=settings&groupIds=7');
    await act(async () => scopeCheckboxes()[1].props.onChange());
    expect(bodyText()).toContain('规则未保存，当前仅为预览');
    expect(bodyText()).toContain('offline');
    await act(async () => button('重新保存规则')!.props.onClick());
    expect(mocks.saveScope).toHaveBeenLastCalledWith({ groupIds: [7, 9], exclusions: [] });
    expect(bodyText()).not.toContain('规则未保存，当前仅为预览');
  });

  it('does not overwrite standing exclusions when the initial scope cannot be read', async () => {
    mocks.scope.mockRejectedValue(new Error('offline'));
    await mount('/profit?view=settings&groupIds=7');
    expect(bodyText()).toContain('读取已保存的归属与排除规则失败');
    expect(scopeCheckboxes().every((box) => box.props.disabled)).toBe(true);
    await act(async () => scopeCheckboxes()[1].props.onChange());
    expect(mocks.saveScope).not.toHaveBeenCalled();
  });

  it('offers a date control that switches the whole page to a settled day', async () => {
    await mount('/profit?day=2026-12-01&groupIds=7');
    const dateInput = renderer!.root.findAllByType('input')
      .find((node) => node.props['aria-label'] === '结算日期');
    expect(dateInput).toBeTruthy();
    expect(mocks.overview).toHaveBeenCalledWith(expect.objectContaining({ mode: 'settled', day: '2026-12-01' }));
  });

  it('requires an explicit review acknowledgement and shows the frozen report after confirmation', async () => {
    const report = overview({ mode: 'settled', day: '2026-12-01', revision: 'reviewed-revision' });
    report.upstream.sites[0].status = 'settled';
    mocks.overview.mockResolvedValue(report);
    mocks.archiveReport.mockResolvedValue({ ...report, archive: { archivedAt: '2026-12-02T00:00:00Z', note: '', version: 1, digest: 'hash' } });
    await mount('/profit?day=2026-12-01&groupIds=7');
    expect(button('确认归档')!.props.disabled).toBe(true);
    const checkbox = renderer!.root.findAllByType('input').find((input) => input.props.type === 'checkbox')!;
    await act(async () => checkbox.props.onChange({ target: { checked: true } }));
    expect(button('确认归档')!.props.disabled).toBe(false);
    await act(async () => button('确认归档')!.props.onClick());
    expect(mocks.archiveReport).toHaveBeenCalledWith({ day: report.day, groupIds: [7], exclusions: [], note: '', revision: 'reviewed-revision' });
    expect(bodyText()).toContain('已归档 · 永久保留');
    expect(button('导出归档')).toBeTruthy();
    expect(button('确认归档')).toBeUndefined();
    expect(scopeCheckboxes()).toHaveLength(0);
  });

  it('surfaces a changed-preview error without marking a day archived', async () => {
    const report = overview({ mode: 'settled', day: '2026-12-01', revision: 'old' });
    report.upstream.sites[0].status = 'settled';
    mocks.overview.mockResolvedValue(report);
    mocks.archiveReport.mockRejectedValue(new Error('数据或核算规则已变化，请刷新并重新核对后归档。'));
    await mount('/profit?day=2026-12-01&groupIds=7');
    const checkbox = renderer!.root.findAllByType('input').find((input) => input.props.type === 'checkbox')!;
    await act(async () => checkbox.props.onChange({ target: { checked: true } }));
    await act(async () => button('确认归档')!.props.onClick());
    expect(bodyText()).toContain('请刷新并重新核对');
    expect(button('导出归档')).toBeUndefined();
  });

  it('browses old archives without loading live usage, then opens a read-only report', async () => {
    mocks.archives.mockResolvedValue({ items: [{ day: '2020-01-01', timeZone: 'Asia/Shanghai',
      archivedAt: '2020-01-02T00:00:00Z', note: 'Reviewed long ago', revenue: 30, upstream: 12.5, profit: 17.5 }], total: 1, page: 1, pageSize: 20 });
    mocks.overview.mockResolvedValue(overview({ mode: 'settled', day: '2020-01-01',
      archive: { archivedAt: '2020-01-02T00:00:00Z', note: 'Reviewed long ago', version: 1, digest: 'hash' } }));
    await mount('/profit?view=archives');
    expect(mocks.overview).not.toHaveBeenCalled();
    expect(bodyText()).toContain('Reviewed long ago');
    await act(async () => button('查看日报')!.props.onClick());
    expect(mocks.overview).toHaveBeenCalledWith(expect.objectContaining({ day: '2020-01-01' }));
    expect(bodyText()).toContain('已归档 · 永久保留');
    expect(scopeCheckboxes()).toHaveLength(0);
    expect(mocks.dimensions).not.toHaveBeenCalled();
  });
});
