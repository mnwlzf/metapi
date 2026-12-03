import { useMemo, useState } from 'react';
import type { ProfitOverview } from '../../../server/shared/profit.js';
import { MobileCard, MobileField } from '../../components/MobileCard.js';
import { tr } from '../../i18n.js';
import { count, money } from './profitModel.js';

/** Report rows are read-only, including names and flags from confirmed snapshots. */
export default function ProfitReportBreakdown({ data, isMobile }: { data: ProfitOverview; isMobile: boolean }) {
  const [view, setView] = useState<'groups' | 'users'>('groups');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const rows = useMemo(() => {
    const source = view === 'groups' ? data.groups.map((row) => ({
      key: String(row.groupId), name: row.groupName || tr('未归属分组'), meta: `#${row.groupId}`,
      amount: row.downstream, revenue: row.revenue, requests: row.requests,
      status: !row.selected ? tr('其它来源') : row.excluded ? tr('整组排除') : tr('归属分组'),
    })) : data.users.map((row) => ({ key: `${row.groupId}:${row.userId}`, name: row.userName, meta: `${row.groupName} · #${row.userId}`,
      amount: row.downstream, revenue: row.excluded ? 0 : row.downstream, requests: row.requests,
      status: row.excludedByGroup ? tr('整组排除') : row.excluded ? tr('用户排除') : tr('计入'),
    }));
    const needle = search.trim().toLowerCase();
    return source.filter((row) => `${row.name} ${row.meta}`.toLowerCase().includes(needle)).sort((a, b) => b.revenue - a.revenue || b.amount - a.amount);
  }, [data, view, search]);
  const pages = Math.max(1, Math.ceil(rows.length / 10));
  const current = Math.min(page, pages);
  const visible = rows.slice((current - 1) * 10, current * 10);
  return <section className="card profit-section pr-breakdown"><header className="profit-section-header"><div>
    <h3>{tr('下游核算明细')}</h3><p>{tr('原始消费与计入金额并列展示，快速核对每项归属与排除结果。')}</p></div>
    <div className="profit-segmented" aria-label={tr('核算明细维度')} role="group">
      {(['groups', 'users'] as const).map((id) => <button key={id} aria-pressed={view === id}
        onClick={() => { setView(id); setPage(1); setSearch(''); }}>{tr(id === 'groups' ? '分组' : '用户')}</button>)}
    </div></header>
    <div className="pr-search"><input className="input" type="search" aria-label={tr('搜索核算明细')} placeholder={tr('搜索名称或 ID')}
      value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} /><span>{rows.length} {tr('条记录')}</span></div>
    {!rows.length ? <div className="profit-empty">{tr('没有匹配的用量记录。')}</div> : isMobile ? <div className="profit-card-list">
      {visible.map((row) => <MobileCard key={row.key} title={row.name} headerActions={<span className="profit-badge is-muted">{row.status}</span>}>
        <MobileField label={tr('归属')} value={row.meta} /><MobileField label={tr('计入金额')} value={money(row.revenue)} />
        <MobileField label={tr('原始消费')} value={money(row.amount)} /><MobileField label={tr('请求数')} value={count(row.requests)} /></MobileCard>)}
    </div> : <div className="profit-table-wrap"><table className="data-table"><thead><tr><th>{tr('名称')}</th><th>{tr('核算归属')}</th>
      <th className="profit-amount">{tr('计入金额')}</th><th className="profit-amount">{tr('原始消费')}</th><th className="profit-amount">{tr('请求数')}</th></tr></thead>
      <tbody>{visible.map((row) => <tr key={row.key}><td><strong>{row.name}</strong><small className="pr-cell-sub">{row.meta}</small></td>
        <td><span className="profit-badge is-muted">{row.status}</span></td><td className="profit-amount">{money(row.revenue)}</td>
        <td className="profit-amount profit-muted">{money(row.amount)}</td><td className="profit-amount">{count(row.requests)}</td></tr>)}</tbody></table></div>}
    <div className="pg-pagination"><span>{tr('合计计入')} {money(data.downstream.amount)}</span><div>
      <button className="btn btn-ghost" disabled={current === 1} onClick={() => setPage(current - 1)}>{tr('上一页')}</button><span>{current} / {pages}</span>
      <button className="btn btn-ghost" disabled={current === pages} onClick={() => setPage(current + 1)}>{tr('下一页')}</button></div></div>
  </section>;
}
