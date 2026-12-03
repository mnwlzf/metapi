import { useState } from 'react';
import type { ProfitOverview } from '../../../server/shared/profit.js';
import { api } from '../../api.js';
import { tr } from '../../i18n.js';
import { money, when } from './profitModel.js';

export default function ProfitArchiveActions({ data, disabled, onArchived }: {
  data: ProfitOverview; disabled: boolean; onArchived: (data: ProfitOverview) => void;
}) {
  const [note, setNote] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const archive = data.archive;
  if (archive) return <section className="pr-frozen" aria-label={tr('已归档日报')}>
    <div><strong>{tr('已归档 · 永久保留')}</strong><p>{when(archive.archivedAt)} · {tr('已固定当时的金额、明细和核算规则。')}</p>
      {archive.note && <p className="pr-note">{archive.note}</p>}</div>
    <button className="btn btn-ghost" onClick={() => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = `profit-${data.day}.json`;
      link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }}>{tr('导出归档')}</button>
  </section>;

  if (data.mode === 'today') return null;
  const complete = data.revision && data.profit.amount !== null && data.downstream.amount !== null
    && data.filters.groupIds.length > 0 && data.upstream.sites.length > 0
    && data.upstream.sites.every((site) => site.status === 'settled' && site.amount !== null);
  return <details className="card pr-confirm">
    <summary><span><strong>{tr('确认本日报表并归档')}</strong><small>{tr('核对完成后保存，后续修改设置将不再影响本日。')}</small></span>
      <span className="profit-badge">{tr('待确认')}</span></summary>
    <div className="pr-confirm-body">
      <dl className="pr-review"><div><dt>{tr('日期')}</dt><dd>{data.day}</dd></div>
        <div><dt>{tr('下游计入')}</dt><dd>{money(data.downstream.amount)}</dd></div>
        <div><dt>{tr('上游成本')}</dt><dd>{money(data.upstream.amount)}</dd></div>
        <div><dt>{tr('毛利')}</dt><dd>{money(data.profit.amount)}</dd></div></dl>
      <p className="profit-muted">{tr('归档包含完整日报及当时的规则，永久保存，不自动覆盖。系统备份的“全部数据”或“设置偏好”包含归档。')}</p>
      {!complete && <p role="status" className="profit-notice is-warning">{tr('数据尚不完整：请先补齐上游结算与下游数据，并选择归属分组。')}</p>}
      <label className="pr-note-label">{tr('归档备注（选填）')}<textarea className="input" rows={2} maxLength={500}
        value={note} onChange={(event) => setNote(event.target.value)} /></label>
      <div className="pr-confirm-footer"><label><input type="checkbox" checked={confirmed} disabled={saving}
        onChange={(event) => setConfirmed(event.target.checked)} />{tr('我已核对金额与核算规则')}</label>
        <button className="btn btn-primary" disabled={!complete || !confirmed || saving || disabled} onClick={async () => {
          setSaving(true); setError('');
          try { onArchived(await api.archiveProfitReport({ day: data.day, revision: data.revision!,
            groupIds: data.filters.groupIds, exclusions: data.filters.exclusions, note })); }
          catch (caught) { setError(caught instanceof Error ? caught.message : tr('归档失败')); }
          finally { setSaving(false); }
        }}>{saving ? tr('正在归档…') : tr('确认归档')}</button></div>
      {error && <div role="alert" className="profit-notice is-error">{error}</div>}
    </div>
  </details>;
}
