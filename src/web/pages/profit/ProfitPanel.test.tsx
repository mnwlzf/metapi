import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import type { ProfitOverview } from '../../../server/shared/profit.js';
import ProfitPanel from './ProfitPanel.js';

const mocks = vi.hoisted(() => ({
  overview: vi.fn(),
  dimensions: vi.fn(),
  dbConfig: vi.fn(),
  mobile: false,
}));

vi.mock('../../api.js', () => ({
  api: {
    getProfitOverview: mocks.overview,
    getProfitDimensions: mocks.dimensions,
    getProfitDbConfig: mocks.dbConfig,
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
    downstream: {
      amount: null,
      requests: null,
      unattributed: 0,
      sites: [{ siteId: 1, siteName: 'workbuddy', amount: null, requests: null, status: 'unconfigured' }],
      configuredSites: 0,
      totalSites: 1,
    },
    profit: { amount: null, margin: null, low: null, high: null },
    groups: [],
    users: [],
    notices: [{ code: 'downstream-db-unconfigured', level: 'info' }],
    filters: { siteIds: [], groupIds: [], userIds: [] },
    ...overrides,
  };
}

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('');
}

let renderer: ReactTestRenderer | null = null;

async function mount(path = '/profit') {
  await act(async () => {
    renderer = create(<MemoryRouter initialEntries={[path]}><ProfitPanel /></MemoryRouter>);
  });
}

function bodyText(): string {
  return textOf(renderer!.root);
}

function button(label: string) {
  return renderer!.root.findAllByType('button').find((node) => textOf(node) === label);
}

beforeEach(() => {
  mocks.mobile = false;
  mocks.overview.mockResolvedValue(overview());
  mocks.dimensions.mockResolvedValue({ status: 'unconfigured', groups: [], users: [], truncated: false });
  mocks.dbConfig.mockResolvedValue({ siteId: 1, configured: false, host: null, database: null, updatedAt: null });
});

afterEach(() => {
  if (renderer) act(() => renderer!.unmount());
  renderer = null;
  vi.clearAllMocks();
});

describe('profit workspace without a downstream database', () => {
  it('renders the upstream figure and explains the missing downstream side', async () => {
    await mount();
    const text = bodyText();
    expect(text).toContain('盈亏分析');
    expect(text).toContain('$12.50');
    // No crash, no error banner: the missing configuration is a normal state.
    expect(text).toContain('尚未配置下游数据库');
    expect(text).not.toContain('读取盈亏数据失败');
  });

  it('keeps the group and user pickers empty instead of failing', async () => {
    await mount('/profit?tab=groups');
    expect(mocks.overview).toHaveBeenCalled();
    expect(bodyText()).toContain('所选范围内没有分组消费记录。');
  });

  it('shows every tab as a separate functional area', async () => {
    await mount();
    for (const label of ['今日盈亏', '历史结算', '分组明细', '用户明细', '数据连接']) {
      expect(button(label), label).toBeTruthy();
    }
  });

  it('offers the connection form per site on the connections tab', async () => {
    await mount('/profit?tab=connection');
    const text = bodyText();
    expect(text).toContain('下游数据库连接');
    expect(text).toContain('workbuddy');
    expect(text).toContain('未配置');
    expect(text).toContain('需要 PostgreSQL 只读账号');
  });

  it('shows an error banner when the overview request fails, and can retry', async () => {
    mocks.overview.mockRejectedValueOnce(new Error('boom'));
    await mount();
    expect(bodyText()).toContain('boom');
    expect(button('重试')).toBeTruthy();
  });

  it('switches the settled tab to the settlement date picker', async () => {
    await mount('/profit?tab=settled&day=2026-12-01');
    expect(bodyText()).toContain('结算日期');
    expect(mocks.overview).toHaveBeenCalledWith(expect.objectContaining({ mode: 'settled', day: '2026-12-01' }));
  });
});
