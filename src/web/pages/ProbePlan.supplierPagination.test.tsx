import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import ProbePlan from './ProbePlan.js';

const { state, refetch } = vi.hoisted(() => ({
  state: { data: null as unknown, mobile: false },
  refetch: vi.fn(async () => ({})),
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: state.data, refetch, isLoading: false, isFetching: false }),
}));
vi.mock('../api.js', () => ({
  api: {
    runFirstVerification: vi.fn(async () => ({})),
    saveFirstVerificationSettings: vi.fn(async () => ({})),
    setModelProbeInterval: vi.fn(async () => ({})),
    probeSiteNow: vi.fn(async () => ({})),
  },
}));
vi.mock('../components/useIsMobile.js', () => ({ useIsMobile: () => state.mobile }));
vi.mock('../components/Toast.js', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));

function keyFor(siteId: number, siteName: string) {
  return {
    keyId: siteId * 10, keyName: `key-${siteId}`, keyGroup: null,
    accountId: siteId, accountName: `account-${siteId}`,
    siteId, siteName, platform: 'new-api',
    available: true, connectivity: true, availabilityLatencyMs: 120, availabilityCheckedAt: null,
    routeState: 'available', recentCalls: 0, lastProbe: null,
  };
}

function modelFor(modelName: string, sites: Array<{ id: number; name: string }>) {
  return {
    modelName, type: 'text', tab: 'probeable', recentCalls: 0,
    intervalHours: 24, automaticIntervalHours: 24, overridden: false,
    pendingVerificationCount: 0,
    keyResults: sites.map((site) => keyFor(site.id, site.name)),
    manualExcludedKeys: [], policyExcludedKeys: [],
  };
}

describe('probe plan supplier filter and pagination', () => {
  let view: ReactTestRenderer;
  afterEach(() => { act(() => view?.unmount()); vi.clearAllMocks(); });

  function mount(modelCount: number, mobile = false) {
    state.mobile = mobile;
    const alpha = { id: 1, name: 'alpha-relay' };
    const beta = { id: 2, name: 'beta-relay' };
    const models = Array.from({ length: modelCount }, (_, index) => (
      // The last two models come from beta only, so the filter has something to keep.
      modelFor(`model-${index}`, index >= modelCount - 2 ? [beta] : [alpha])
    ));
    state.data = {
      intervals: [1, 6, 24, 72],
      models,
      firstVerification: {
        settings: { enabled: true, batchSize: 4, hourlyLimit: 48, dailyCostLimitUsd: 1, concurrency: 2, mediaHourlyLimit: 2, groupIntervalSeconds: 2 },
        budget: { running: false, pauseReason: null, hourlyUsed: 0, mediaHourlyUsed: 0, dailyCostUsd: 0, unknownCostCount: 0, lastBatch: null },
      },
    };
    act(() => { view = create(<ProbePlan />); });
  }

  function renderedModelNames(): string[] {
    return view.root
      .findAll((node) => node.type === 'span' && node.props.className === 'probe-plan-model-name')
      .map((node) => node.children.join(''));
  }

  it('shows one page of rows and offers a supplier select', () => {
    mount(12);
    // Default desktop page size is 10, so a 12-model plan must not render all 12.
    expect(renderedModelNames()).toHaveLength(10);

    const supplierSelect = view.root.findAll((node) => (
      node.type === 'select' && node.props['aria-label'] === '按供应商筛选'
    ))[0];
    const labels = supplierSelect.findAllByType('option').map((option) => option.children.join(''));
    expect(labels).toContain('全部供应商');
    expect(labels).toContain('alpha-relay');
    expect(labels).toContain('beta-relay');
  });

  it('narrows the list to the selected supplier and resets to page one', () => {
    mount(12);
    const supplierSelect = view.root.findAll((node) => (
      node.type === 'select' && node.props['aria-label'] === '按供应商筛选'
    ))[0];

    act(() => { supplierSelect.props.onChange({ target: { value: '2' } }); });

    expect(renderedModelNames()).toEqual(['model-10', 'model-11']);
  });
});
