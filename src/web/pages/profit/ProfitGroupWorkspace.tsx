import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ProfitAnalytics } from '../../../server/shared/profit.js';
import { MobileCard, MobileField } from '../../components/MobileCard.js';
import { tr } from '../../i18n.js';
import { count, money, share } from './profitModel.js';
import type { ProfitWorkspaceGroup } from './profitGroups.js';
import './groupWorkspace.css';

type Filter = 'all' | 'owned' | 'unowned' | 'excluded' | 'quiet';
type Props = {
  groups: ProfitWorkspaceGroup[];
  selected: number[];
  total: number | null;
  isMobile: boolean;
  saving: boolean;
  usageAvailable: boolean;
  activity?: ProfitAnalytics['groups'];
  catalogStatus: 'loading' | 'ok' | 'error';
  onRetryCatalog: () => void;
  onChange: (ids: number[]) => void;
};
const PAGE_SIZE = 12;

export default function ProfitGroupWorkspace({
  groups, selected, total, isMobile, saving, usageAvailable, activity, catalogStatus, onRetryCatalog, onChange,
}: Props) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState('revenue');
  const [page, setPage] = useState(1);
  const activityByGroup = useMemo(() => new Map(activity?.map((row) => [row.groupId, row]) ?? []), [activity]);
  const groupTokens = (id: number) => {
    const row = activityByGroup.get(id);
    return row ? count(row.inputTokens + row.outputTokens + row.cacheCreationTokens + row.cacheReadTokens) : '—';
  };
  const counts = useMemo(() => ({
    all: groups.length,
    owned: groups.filter((row) => row.selected).length,
    unowned: groups.filter((row) => !row.selected).length,
    excluded: groups.filter((row) => row.excluded).length,
    quiet: groups.filter((row) => row.requests === 0).length,
  }), [groups]);
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return groups.filter((row) => {
      const matches = !needle || `${row.groupName} ${row.groupId} ${row.platform ?? ''}`.toLowerCase().includes(needle);
      return matches && (filter === 'all' || (filter === 'owned' && row.selected)
        || (filter === 'unowned' && !row.selected) || (filter === 'excluded' && row.excluded)
        || (filter === 'quiet' && row.requests === 0));
    }).sort((a, b) => {
      if (sort === 'name') return a.groupName.localeCompare(b.groupName) || a.groupId - b.groupId;
      const diff = sort === 'requests' ? b.requests - a.requests : sort === 'downstream' ? b.downstream - a.downstream : b.revenue - a.revenue;
      return diff || Number(b.selected) - Number(a.selected) || b.downstream - a.downstream || a.groupId - b.groupId;
    });
  }, [groups, search, filter, sort]);
  useEffect(() => setPage(1), [search, filter, sort]);
  const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages);
  const rows = visible.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const editable = visible.filter((row) => row.groupId > 0);
  function toggle(row: ProfitWorkspaceGroup) {
    onChange(row.selected ? selected.filter((id) => id !== row.groupId) : [...selected, row.groupId].sort((a, b) => a - b));
  }
  function batch(owned: boolean) {
    const ids = new Set(editable.map((row) => row.groupId));
    onChange(owned ? [...new Set([...selected, ...ids])].sort((a, b) => a - b) : selected.filter((id) => !ids.has(id)));
  }
  function rule(row: ProfitWorkspaceGroup) {
    return row.excluded ? tr('整组排除') : !row.selected ? tr('未归属')
      : row.revenue < row.downstream ? tr('部分用户排除') : tr('计入核算');
  }
  const amount = (value: number) => money(usageAvailable ? value : null);
  const ownership = (row: ProfitWorkspaceGroup) => row.groupId === 0 ? <span className="profit-muted">—</span> : (
    <label className="pg-ownership">
      <input type="checkbox" checked={row.selected} disabled={saving}
        aria-label={`${row.groupName} ${tr('归属')}`} onChange={() => toggle(row)} />
      <span>{row.selected ? tr('已归属') : tr('未归属')}</span>
    </label>
  );
  return <section className="card profit-section pg-workspace" aria-label={tr('下游分组与归属')}>
    <header className="pg-heading">
      <div><h3>{tr('下游分组与归属')}</h3><p>{tr('完整分组目录，包含当日无消费的分组。只有归属分组参与核算，排除规则继续生效。')}</p></div>
      <Link className="btn btn-ghost btn-outline" to="/profit/exclusions">{tr('收入排除配置')} ↗</Link>
    </header>
    <div className="pg-stats">
      <span>{tr('全部分组')} <strong>{counts.all}</strong></span>
      <span>{tr('已归属')} <strong>{counts.owned}</strong></span>
      <span>{tr('计入核算')} <strong>{money(total)}</strong></span>
      <span>{saving ? tr('保存中…') : tr('勾选后自动保存')}</span>
    </div>
    {catalogStatus !== 'ok' && <div className="pg-catalog-notice" role="status">
      {catalogStatus === 'loading' ? tr('正在读取完整分组目录…') : <>{tr('分组目录读取失败，当前仅显示已有消费及已保存的分组。')}
        <button className="btn btn-link" onClick={onRetryCatalog}>{tr('重新读取')}</button></>}
    </div>}
    <div className="pg-tools">
      <input className="input" type="search" value={search} placeholder={tr('搜索分组名称、ID 或平台')}
        aria-label={tr('搜索分组')} onChange={(event) => setSearch(event.target.value)} />
      <select className="input" aria-label={tr('分组显示范围')} value={filter} onChange={(event) => setFilter(event.target.value as Filter)}>
        {([['all', () => tr('全部分组')], ['owned', () => tr('已归属')], ['unowned', () => tr('未归属')], ['excluded', () => tr('整组排除')], ['quiet', () => tr('无请求')]] as const)
          .map(([value, label]) => <option key={value} value={value}>{label()} ({counts[value]})</option>)}
      </select>
      <select className="input" aria-label={tr('分组排序')} value={sort} onChange={(event) => setSort(event.target.value)}>
        <option value="revenue">{tr('按计入金额')}</option><option value="downstream">{tr('按原始消费')}</option>
        <option value="requests">{tr('按请求量')}</option><option value="name">{tr('按名称')}</option>
      </select>
    </div>
    <div className="pg-batch">
      <span>{tr('匹配')} {visible.length} {tr('个分组')}</span>
      <button className="btn btn-ghost" disabled={saving || !editable.some((row) => !row.selected)} onClick={() => batch(true)}>{tr('归属当前结果')}</button>
      <button className="btn btn-ghost" disabled={saving || !editable.some((row) => row.selected)} onClick={() => batch(false)}>{tr('移出当前结果')}</button>
    </div>
    {rows.length === 0 ? <div className="profit-empty">{search || filter !== 'all' ? tr('没有匹配的分组，试试其他搜索或范围。') : tr('暂无分组，请检查下游连接或重新读取目录。')}</div>
      : isMobile ? <div className="pg-mobile-list">{rows.map((row) => <MobileCard key={row.groupId}
        title={row.groupId === 0 ? tr('未归属分组') : row.groupName} subtitle={`#${row.groupId} · ${row.platform ?? tr('目录外')}`} headerActions={ownership(row)}>
        <MobileField label={tr('核算状态')} value={rule(row)} />
        <MobileField label={tr('原始消费')} value={amount(row.downstream)} />
        <MobileField label={tr('计入核算')} value={amount(row.revenue)} />
        <MobileField label={tr('请求数')} value={usageAvailable ? count(row.requests) : '—'} />
        {activity && <><MobileField label={tr('活跃用户 / 模型')} value={`${activityByGroup.get(row.groupId)?.users ?? 0} / ${activityByGroup.get(row.groupId)?.models ?? 0}`} />
          <MobileField label="Token" value={groupTokens(row.groupId)} /></>}
      </MobileCard>)}</div>
        : <div className="profit-table-wrap"><table className="data-table pg-table"><thead><tr>
          <th>{tr('归属')}</th><th>{tr('分组')}</th><th>{tr('核算状态')}</th><th className="profit-amount">{tr('原始消费')}</th>
          <th className="profit-amount">{tr('计入核算')}</th><th className="profit-amount">{tr('请求数')}</th><th className="profit-amount">{tr('贡献占比')}</th>
        </tr></thead><tbody>{rows.map((row) => <tr key={row.groupId}>
          <td>{ownership(row)}</td><td><strong>{row.groupId === 0 ? tr('未归属分组') : row.groupName}</strong>
            <small>#{row.groupId} · {row.platform ?? (row.catalogued ? '—' : tr('目录外'))}{row.status && row.status !== 'active' ? ` · ${row.status}` : ''}</small>
            {activityByGroup.has(row.groupId) && <small>{activityByGroup.get(row.groupId)!.users} {tr('个用户')} · {activityByGroup.get(row.groupId)!.models} {tr('个模型')}</small>}</td>
          <td><span className={`profit-badge is-${row.excluded ? 'warning' : row.selected ? 'success' : 'muted'}`}>{rule(row)}</span></td>
          <td className="profit-amount profit-muted">{amount(row.downstream)}</td><td className="profit-amount">{amount(row.revenue)}</td>
          <td className="profit-amount profit-muted">{usageAvailable ? count(row.requests) : '—'}{activityByGroup.has(row.groupId) && <small>{groupTokens(row.groupId)} Tokens</small>}</td>
          <td className="profit-amount profit-muted">{row.selected && !row.excluded && usageAvailable ? share(row.revenue, total) : '—'}</td>
        </tr>)}</tbody></table></div>}
    <footer className="pg-pagination"><span>{visible.length ? `${(currentPage - 1) * PAGE_SIZE + 1}–${Math.min(currentPage * PAGE_SIZE, visible.length)} / ${visible.length}` : '0 / 0'}</span>
      <div><button className="btn btn-ghost" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>{tr('上一页')}</button>
        <span>{currentPage} / {pages}</span><button className="btn btn-ghost" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>{tr('下一页')}</button></div>
    </footer>
  </section>;
}
