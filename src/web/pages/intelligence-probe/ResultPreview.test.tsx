import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import ResultPreview from './ResultPreview.js';

const { result } = vi.hoisted(() => ({ result: {
  siteName: '站点甲', keyName: 'Key 甲', model: 'model-a', attempt: 1,
  startedAt: '2026-12-02T00:00:00Z', expiresAt: '2026-12-09T00:00:00Z',
  reason: '正常', html: '<script>drawPelican()</script><canvas></canvas>', resultJson: '',
} }));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: result, isLoading: false }) }));
vi.mock('../../components/CenteredModal.js', () => ({ default: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

describe('pelican result preview', () => {
  it('renders artwork in an isolated frame and switches to source and assessment', () => {
    result.resultJson = JSON.stringify({ assessment: { quality: 'normal' }, result: { html: result.html } });
    const view = create(<ResultPreview id="one" onClose={() => {}} />);
    const frame = view.root.findByType('iframe');
    expect(frame.props.sandbox).toBe('allow-scripts');
    expect(frame.props.srcDoc).toContain("connect-src 'none'");
    expect(frame.props.srcDoc).toContain(result.html);
    const tabs = view.root.findAllByType('button');
    act(() => tabs[1].props.onClick());
    expect(view.root.findByType('pre').children.join('')).toBe(result.html);
    act(() => tabs[2].props.onClick());
    expect(view.root.findByType('pre').children.join('')).toContain('normal');
    expect(view.root.findByType('pre').children.join('')).not.toContain('drawPelican');
    act(() => view.unmount());
  });
  it('shows an old malformed assessment without crashing the preview', () => {
    result.resultJson = 'old incomplete assessment';
    const view = create(<ResultPreview id="two" onClose={() => {}} />);
    act(() => view.root.findAllByType('button')[2].props.onClick());
    expect(view.root.findByType('pre').children.join('')).toBe(result.resultJson);
    act(() => view.unmount());
  });
});
