import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import IntelligenceProbe from './IntelligenceProbe.js';
import type { IntelligenceTarget } from '../../server/contracts/intelligenceProbe.js';

const { state, save, run, settingsSave } = vi.hoisted(() => ({
  state: { mobile: false, targets: [] as IntelligenceTarget[] },
  save: vi.fn(async () => ({})), run: vi.fn(async () => ({ queued: 1, skipped: 0 })), settingsSave: vi.fn(async () => ({})),
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: { queryKey: string[] }) => ({
  data: options.queryKey[0] === 'intelligence-probe' ? {
    settings: { scheduled: false, automatic: false, model: 'gpt-default', intervalHours: 24, maxAttempts: 3, disableOnFailure: false, minRate: null, maxRate: null, reasoningEffort: 'low', sites: {} },
    sites: [{ id: 1, name: '站点甲' }], targets: state.targets,
  } : { items: [], total: 0 },
  refetch: vi.fn(async () => ({})), isLoading: false,
}) }));
vi.mock('../api.js', () => ({ api: { getIntelligenceOverview: vi.fn(), getIntelligenceLogs: vi.fn(), saveIntelligenceKey: save, runIntelligenceTests: run, saveIntelligenceSettings: settingsSave, cancelIntelligenceTests: vi.fn(async () => ({})) } }));
vi.mock('../components/useIsMobile.js', () => ({ useIsMobile: () => state.mobile }));
vi.mock('../components/Toast.js', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));

describe('intelligence probe page', () => {
  let view: ReactTestRenderer;
  afterEach(() => { act(() => view?.unmount()); vi.clearAllMocks(); });
  function mount(mobile = false) {
    state.mobile = mobile;
    state.targets = [{ id: 'token:1', siteId: 1, siteName: '站点甲', accountId: 1, tokenId: 1, keyName: 'Key 甲', keyMasked: 'sk-***',
      group: 'default', rate: 0.3, models: ['key-only-model', 'key-second-model'], model: 'gpt-default',
      policy: { mode: 'auto', model: null }, manualDisabled: false, blocked: false, eligible: true, reason: '允许检测',
      intervalHours: 24, lastRunAt: null, nextRunAt: null, lastQuality: null, lastReason: null, lastModel: null, running: false, queued: false }];
    act(() => { view = create(<IntelligenceProbe />); });
  }
  const text = () => JSON.stringify(view.toJSON());
  it('separates keys, records and configuration and defaults to observation', () => {
    mount(); expect(text()).toContain('观察模式');
    const tabs = view.root.findAll((node) => node.type === 'button' && node.props.role === 'tab');
    expect(tabs.map((node) => node.children.join(''))).toEqual(['Key 管理', '检测记录', '检测配置']);
    act(() => tabs[2].props.onClick());
    const checkboxes = view.root.findAll((node) => node.type === 'input' && node.props.type === 'checkbox');
    expect(checkboxes.map((node) => node.props.checked)).toEqual([false, false, false]);
    expect(text()).toContain('站点检测间隔'); expect(text()).toContain('每轮最多尝试次数');
  });
  it('uses key-specific models for overrides and requires saving before a test', async () => {
    mount();
    const model = view.root.findByProps({ 'aria-label': 'Key 甲 检测模型' });
    expect(model.findAllByType('option').map((node) => node.props.value)).toEqual(['', 'key-only-model', 'key-second-model']);
    act(() => model.props.onChange({ target: { value: 'key-only-model' } }));
    const runButton = view.root.findAll((node) => node.type === 'button' && node.children.join('') === '立即检测')[0];
    expect(runButton.props.disabled).toBe(true);
    const saveButton = view.root.findAll((node) => node.type === 'button' && node.children.join('') === '保存')[0];
    await act(async () => { await saveButton.props.onClick(); });
    expect(save).toHaveBeenCalledWith('token:1', { mode: 'auto', model: 'key-only-model' });
  });
  it('uses mobile cards with the same model and participation controls', () => {
    mount(true);
    expect(view.root.findAll((node) => node.type === 'div' && String(node.props.className).includes('mobile-card-header')).length).toBeGreaterThan(0);
    expect(view.root.findByProps({ 'aria-label': 'Key 甲 检测模型' }).findAllByType('option')).toHaveLength(3);
    expect(text()).toContain('参与方式');
  });
});
