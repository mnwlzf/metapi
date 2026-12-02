import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api.js';
import CenteredModal from '../../components/CenteredModal.js';
import { tr } from '../../i18n.js';
import { formatDateTimeLocal } from '../helpers/checkinLogTime.js';
import { QualityChip, rateLabel } from './presentation.js';

type View = 'preview' | 'source' | 'assessment';

export default function ResultPreview({ id, onClose }: { id: string; onClose: () => void }) {
  const [view, setView] = useState<View>('preview');
  const views: ReadonlyArray<readonly [View, string]> = [
    ['preview', tr('作品预览')],
    ['source', tr('HTML 源码')],
    ['assessment', tr('评估结果')],
  ];
  const query = useQuery({ queryKey: ['intelligence-result', id], queryFn: () => api.getIntelligenceLog(id), staleTime: 0 });
  const result = query.data;
  let assessment = result?.reason || '';
  if (result?.resultJson) {
    try {
      assessment = JSON.stringify(JSON.parse(result.resultJson), (key, value) => key === 'html' ? tr('[作品源码见 HTML 源码标签]') : value, 2);
    } catch { assessment = result.resultJson; }
  }
  // CSP is inside the isolated srcdoc document. Scripts can render SVG/canvas,
  // but there is no same-origin access, external network, forms or navigation.
  const html = result?.html
    ? `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'"></head><body>${result.html}</body></html>`
    : '';
  return <CenteredModal open title={tr('鹈鹕骑行 · 检测结果')} onClose={onClose} maxWidth={1200} closeOnEscape className="iq-preview-modal">
    {query.isLoading
      ? <div className="iq-preview-loading"><span className="spinner" aria-hidden="true" />{tr('正在读取检测结果…')}</div>
      : query.error
        ? <div className="iq-alert is-danger" role="alert">{tr('读取失败：')}{query.error instanceof Error ? query.error.message : tr('未知错误')}</div>
        : result && <div className="iq-preview">
          <header className="iq-preview-head">
            <div className="iq-preview-heading">
              <h4><span className="iq-preview-site">{result.siteName}</span><span className="iq-preview-sep" aria-hidden="true">/</span>{result.keyName}</h4>
              <div className="iq-preview-chips">
                <span className="iq-meta-chip">{result.model}</span>
                <span className="iq-meta-chip">{rateLabel(result.rate)}</span>
                <span className="iq-meta-chip">{tr('第 {n} 次').replace('{n}', String(result.attempt))}</span>
                <span className="iq-meta-chip">{formatDateTimeLocal(result.startedAt)}</span>
              </div>
            </div>
            <QualityChip quality={result.status} />
          </header>
          <p className="iq-preview-reason">{result.reason}</p>
          <div className="iq-tabs iq-tabs--inline" role="tablist" aria-label={tr('检测结果视图')}>
            {views.map(([value, label]) => <button type="button" key={value} role="tab" aria-selected={view === value}
              className={view === value ? 'active' : ''} onClick={() => setView(value)}>{label}</button>)}
          </div>
          <div className="iq-preview-body">
            {view === 'preview'
              ? html
                ? <iframe title={tr('鹈鹕骑行作品预览')} className="iq-preview-frame" sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={html} />
                : <div className="iq-preview-empty">{tr('本次检测没有生成可预览的作品。')}</div>
              : <pre className="iq-source">{view === 'source' ? result.html || tr('没有 HTML 源码') : assessment}</pre>}
          </div>
          <footer className="iq-preview-foot">
            <span>{tr('记录到期：')}{formatDateTimeLocal(result.expiresAt)}</span>
            <span className="iq-preview-security">{tr('作品在隔离沙箱内渲染，无法联网或访问本系统数据。')}</span>
          </footer>
        </div>}
  </CenteredModal>;
}
