import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { MobileCard, MobileField } from '../../components/MobileCard.js';
import { tr } from '../../i18n.js';
import { money, when } from './profitModel.js';

export default function ProfitArchiveHistory({ onOpen, isMobile }: { onOpen: (day: string) => void; isMobile: boolean }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.getProfitArchives>> | null>(null);
  const [page, setPage] = useState(1);
  const [month, setMonth] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const retry = useCallback(() => setReload((n) => n + 1), []);
  useEffect(() => {
    let active = true;
    setLoading(true); setError('');
    void api.getProfitArchives(page, month).then((result) => { if (active) setData(result); })
      .catch((caught) => { if (active) setError(caught instanceof Error ? caught.message : tr('读取归档失败')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [page, month, reload]);
  return <section className="card profit-section pr-history">
    <header className="profit-section-header"><div><h3>{tr('历史归档')}</h3>
      <p>{tr('仅展示手动确认的日报，永久保留；按归档时的金额与规则回溯。')}</p></div>
      <label>{tr('归档月份')} <input className="input" type="month" value={month}
        onChange={(event) => { setMonth(event.target.value); setPage(1); }} /></label>
      {month && <button className="btn btn-ghost" onClick={() => { setMonth(''); setPage(1); }}>{tr('全部月份')}</button>}
    </header>
    {error ? <div role="alert" className="profit-notice is-error">{error}<button className="btn btn-ghost" onClick={retry}>{tr('重试')}</button></div>
      : loading ? <div className="profit-empty" role="status">{tr('读取归档中…')}</div>
        : !data?.items.length ? <div className="profit-empty">{tr('暂无归档。打开过去日期的日报，核对后即可归档。')}</div>
          : isMobile ? <div className="profit-card-list">{data.items.map((row) => <MobileCard key={row.day} title={row.day}
            headerActions={<button className="btn btn-ghost" onClick={() => onOpen(row.day)}>{tr('查看日报')}</button>}>
            <MobileField label={tr('下游计入')} value={money(row.revenue)} /><MobileField label={tr('上游成本')} value={money(row.upstream)} />
            <MobileField label={tr('毛利')} value={money(row.profit)} /><MobileField label={tr('归档时间')} value={when(row.archivedAt)} />
            {row.note && <p className="pr-note">{row.note}</p>}</MobileCard>)}</div>
            : <div className="profit-table-wrap"><table className="data-table"><thead><tr><th>{tr('日期')}</th><th className="profit-amount">{tr('下游计入')}</th>
              <th className="profit-amount">{tr('上游成本')}</th><th className="profit-amount">{tr('毛利')}</th><th>{tr('归档时间 / 备注')}</th><th /></tr></thead>
              <tbody>{data.items.map((row) => <tr key={row.day}><td><strong>{row.day}</strong><small className="pr-cell-sub">{row.timeZone}</small></td>
                <td className="profit-amount">{money(row.revenue)}</td><td className="profit-amount">{money(row.upstream)}</td><td className="profit-amount">{money(row.profit)}</td>
                <td>{when(row.archivedAt)}<small className="pr-cell-sub pr-note">{row.note}</small></td>
                <td><button className="btn btn-ghost" onClick={() => onOpen(row.day)}>{tr('查看日报')}</button></td></tr>)}</tbody></table></div>}
    <div className="pg-pagination"><span>{tr('共')} {data?.total ?? 0} {tr('份归档')}</span><div>
      <button className="btn btn-ghost" disabled={loading || page === 1} onClick={() => setPage(page - 1)}>{tr('上一页')}</button>
      <span>{page} / {Math.max(1, Math.ceil((data?.total ?? 0) / (data?.pageSize ?? 20)))}</span>
      <button className="btn btn-ghost" disabled={loading || !data || page * data.pageSize >= data.total} onClick={() => setPage(page + 1)}>{tr('下一页')}</button>
    </div></div>
  </section>;
}
