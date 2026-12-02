import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api.js';
import CenteredModal from '../../components/CenteredModal.js';
import { tr } from '../../i18n.js';
import { formatDateTimeLocal } from '../helpers/checkinLogTime.js';

export default function ResultPreview({ id, onClose }: { id: string; onClose: () => void }) {
  const [view, setView] = useState<'preview' | 'source' | 'assessment'>('preview');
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
  return <CenteredModal open title={tr('鹈鹕骑行 · 检测结果')} onClose={onClose} maxWidth={1200} closeOnEscape>
    {query.isLoading ? <p>{tr('正在读取检测结果…')}</p> : query.error ? <p role="alert">{query.error instanceof Error ? query.error.message : tr('读取失败')}</p> : result && <>
      <div className="iq-preview-meta"><strong>{result.siteName} / {result.keyName}</strong><span>{result.model} · {tr('第 {n} 次').replace('{n}', String(result.attempt))} · {formatDateTimeLocal(result.startedAt)}</span><p>{result.reason}</p><small>{tr('记录到期：')}{formatDateTimeLocal(result.expiresAt)}</small></div>
      <div className="iq-tabs" role="tablist" aria-label={tr('检测结果视图')}>{(['preview', 'source', 'assessment'] as const).map((tab) => <button key={tab} role="tab" aria-selected={view === tab} className={view === tab ? 'active' : ''} onClick={() => setView(tab)}>{{ preview: tr('作品预览'), source: tr('HTML 源码'), assessment: tr('评估结果') }[tab]}</button>)}</div>
      {view === 'preview' ? html ? <iframe title={tr('鹈鹕骑行作品预览')} className="iq-preview-frame" sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={html} /> : <p className="iq-muted">{tr('本次检测没有生成可预览的作品。')}</p>
        : <pre className="iq-source">{view === 'source' ? result.html || tr('没有 HTML 源码') : assessment}</pre>}
    </>}
  </CenteredModal>;
}
