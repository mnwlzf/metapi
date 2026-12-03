import { useEffect, useMemo, useState } from 'react';
import type { ProfitOverview, ProfitUsageAggregate } from '../../../server/shared/profit.js';
import { MobileCard, MobileField } from '../../components/MobileCard.js';
import { tr } from '../../i18n.js';
import { count, money, percent, share } from './profitModel.js';
import './usageAnalysis.css';

type View = 'models' | 'groups' | 'users' | 'resources';
const tokens = (row: ProfitUsageAggregate) => row.inputTokens + row.outputTokens + row.cacheCreationTokens + row.cacheReadTokens;
const cacheShare = (row: ProfitUsageAggregate) => {
  const input = row.inputTokens + row.cacheCreationTokens + row.cacheReadTokens;
  return input > 0 ? row.cacheReadTokens / input : null;
};
const averageMs = (sum: number, samples: number) => samples > 0 ? `${(sum / samples / 1000).toFixed(2)}s` : '—';

export default function ProfitUsageAnalysis({ data, isMobile }: { data: ProfitOverview; isMobile: boolean }) {
  const [view, setView] = useState<View>('models');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('revenue');
  const [page, setPage] = useState(1);
  const [hourMetric, setHourMetric] = useState<'requests' | 'revenue'>('requests');
  const analytics = data.analytics;
  const ranked = useMemo(() => {
    if (!analytics) return [];
    const source = view === 'users'
      ? analytics.users.map((row) => ({ ...row, key: String(row.userId), name: row.userName || `#${row.userId}`, meta: `#${row.userId} · ${row.groups} ${tr('个分组')}` }))
      : view === 'groups' ? analytics.groups.map((row) => ({ ...row, key: String(row.groupId),
        name: data.groups.find((group) => group.groupId === row.groupId)?.groupName || `#${row.groupId}`,
        meta: `#${row.groupId} · ${row.users} ${tr('个活跃用户')} · ${row.models} ${tr('个模型')}` }))
        : analytics.models.map((row) => ({ ...row, key: row.model, name: row.model, meta: `${row.users} ${tr('个活跃用户')}` }));
    const needle = search.trim().toLowerCase();
    return source.filter((row) => `${row.name} ${row.key}`.toLowerCase().includes(needle))
      .sort((a, b) => (sort === 'requests' ? b.requests - a.requests : sort === 'tokens' ? tokens(b) - tokens(a)
        : sort === 'downstream' ? b.downstream - a.downstream : b.revenue - a.revenue) || a.name.localeCompare(b.name));
  }, [analytics, data.groups, view, search, sort]);
  useEffect(() => { setPage(1); }, [view, search, sort, data.day]);

  if (!analytics) return <section className="card profit-section pa-section">
    <header className="profit-section-header"><div><h3>{tr('用量与贡献分析')}</h3>
      <p>{!data.filters.groupIds.length ? tr('先选择归属分组，再分析模型与用户用量。')
        : data.downstream.source === 'archive' ? tr('该历史归档未采集模型与时段维度，原有盈亏数据仍可查看。新归档会保留完整分析维度。')
          : tr('暂无可用的用量分析数据，请检查下游连接并刷新。')}</p></div></header>
  </section>;

  const { totals } = analytics;
  const pages = Math.max(1, Math.ceil(ranked.length / 10));
  const current = Math.min(page, pages);
  const rows = ranked.slice((current - 1) * 10, current * 10);
  const maxHour = Math.max(1, ...analytics.hours.map((row) => row[hourMetric]));
  const peak = analytics.hours.reduce((best, row) => row.requests > best.requests ? row : best, analytics.hours[0]);
  const labels: Array<[View, () => string]> = [['models', () => tr('模型贡献')], ['groups', () => tr('分组贡献')], ['users', () => tr('用户贡献')], ['resources', () => tr('资源与计费')]];

  return <section className="card profit-section pa-section" aria-label={tr('用量与贡献分析')}>
    <header className="pa-heading"><div><h3>{tr('用量与贡献分析')}</h3>
      <p>{tr('用量覆盖归属组内全部请求；计入金额遵循整组与用户排除规则。')}</p></div>
      <div className="profit-segmented" role="group" aria-label={tr('分析维度')}>
        {labels.map(([value, label]) => <button key={value} aria-pressed={view === value} onClick={() => { setView(value); setSearch(''); }}>{label()}</button>)}
      </div>
    </header>
    <div className="pa-kpis">
      <div><span>{tr('活跃用户')}</span><strong>{count(analytics.activeUsers)}</strong><small>{analytics.includedUsers} {tr('人参与收入核算')}</small></div>
      <div><span>{tr('请求量')}</span><strong>{count(totals.requests)}</strong><small>{count(totals.includedRequests)} {tr('次参与收入核算')}</small></div>
      <div><span>{tr('Token 用量')}</span><strong>{count(tokens(totals))}</strong><small>{percent(cacheShare(totals))} {tr('缓存读取占比')}</small></div>
      <div><span>{tr('前五用户贡献')}</span><strong>{percent(analytics.topFiveUserShare)}</strong><small>{tr('按计入金额计算集中度')}</small></div>
    </div>

    {view !== 'resources' ? <>
      <div className="pa-ranking-tools"><input className="input" type="search" value={search}
        aria-label={view === 'users' ? tr('搜索贡献用户') : view === 'groups' ? tr('搜索贡献分组') : tr('搜索模型')}
        placeholder={view === 'users' ? tr('搜索用户名称或 ID') : view === 'groups' ? tr('搜索分组名称或 ID') : tr('搜索模型名称')}
        onChange={(event) => setSearch(event.target.value)} />
        <select className="input" aria-label={tr('贡献排序')} value={sort} onChange={(event) => setSort(event.target.value)}>
          <option value="revenue">{tr('按计入金额')}</option><option value="downstream">{tr('按原始消费')}</option>
          <option value="requests">{tr('按请求量')}</option><option value="tokens">{tr('按 Token 用量')}</option>
        </select>
      </div>
      {!rows.length ? <div className="profit-empty">{tr('当前范围没有匹配的用量记录。')}</div>
        : isMobile ? <div className="pa-mobile-list">{rows.map((row) => <MobileCard key={row.key} title={row.name} subtitle={row.meta}>
          <MobileField label={tr('计入核算')} value={`${money(row.revenue)} · ${share(row.revenue, totals.revenue)}`} />
          <MobileField label={tr('原始消费')} value={money(row.downstream)} />
          <MobileField label={tr('请求 / Token')} value={`${count(row.requests)} / ${count(tokens(row))}`} />
          <MobileField label={tr('缓存读取占比')} value={percent(cacheShare(row))} />
        </MobileCard>)}</div>
          : <div className="profit-table-wrap"><table className="data-table pa-table"><thead><tr>
            <th>{view === 'users' ? tr('用户') : view === 'groups' ? tr('分组') : tr('模型')}</th><th className="profit-amount">{tr('计入核算')}</th>
            <th className="profit-amount">{tr('原始消费')}</th><th className="profit-amount">{tr('请求数')}</th>
            <th className="profit-amount">Token</th><th className="profit-amount">{tr('缓存读取占比')}</th>
            <th className="profit-amount">{tr('贡献占比')}</th>
          </tr></thead><tbody>{rows.map((row) => <tr key={row.key}><td><strong>{row.name}</strong><small>{row.meta}</small></td>
            <td className="profit-amount">{money(row.revenue)}</td><td className="profit-amount profit-muted">{money(row.downstream)}</td>
            <td className="profit-amount">{count(row.requests)}</td><td className="profit-amount">{count(tokens(row))}</td>
            <td className="profit-amount profit-muted">{percent(cacheShare(row))}</td>
            <td className="profit-amount"><div className="pa-share"><i style={{ width: `${Math.max(0, Math.min(100, totals.revenue > 0 ? row.revenue / totals.revenue * 100 : 0))}%` }} /></div>
              <small>{share(row.revenue, totals.revenue)}</small></td>
          </tr>)}</tbody></table></div>}
      <div className="pg-pagination"><span>{ranked.length} {view === 'users' ? tr('个用户') : view === 'groups' ? tr('个分组') : tr('个模型')}</span><div>
        <button className="btn btn-ghost" disabled={current === 1} onClick={() => setPage(current - 1)}>{tr('上一页')}</button>
        <span>{current} / {pages}</span><button className="btn btn-ghost" disabled={current === pages} onClick={() => setPage(current + 1)}>{tr('下一页')}</button>
      </div></div>
    </> : <div className="pa-resources">
      <article><h4>{tr('Token 构成')}</h4><dl>
        <div><dt>{tr('输入')}</dt><dd>{count(totals.inputTokens)}</dd></div><div><dt>{tr('输出')}</dt><dd>{count(totals.outputTokens)}</dd></div>
        <div><dt>{tr('缓存创建')}</dt><dd>{count(totals.cacheCreationTokens)}</dd></div><div><dt>{tr('缓存读取')}</dt><dd>{count(totals.cacheReadTokens)}</dd></div>
      </dl><p>{tr('缓存读取占比 = 缓存读取 /（输入 + 缓存创建 + 缓存读取）。')}</p></article>
      <article><h4>{tr('计费构成')}</h4><dl>
        <div><dt>{tr('余额消费')}</dt><dd>{money(totals.balanceAmount)}</dd></div><div><dt>{tr('订阅用量折算')}</dt><dd>{money(totals.subscriptionAmount)}</dd></div>
        {totals.otherBillingAmount !== 0 && <div><dt>{tr('其他计费')}</dt><dd>{money(totals.otherBillingAmount)}</dd></div>}
        <div><dt>{tr('原价用量')}</dt><dd>{money(totals.listAmount)}</dd></div>
      </dl><p>{tr('余额与订阅仅显示计入核算的部分；原价覆盖全部归属组用量，不代表上游成本。')}</p></article>
      <article><h4>{tr('单位用量与响应')}</h4><dl>
        <div><dt>{tr('每次计入请求金额')}</dt><dd>{money(totals.includedRequests > 0 ? totals.revenue / totals.includedRequests : null)}</dd></div>
        <div><dt>{tr('平均响应时长')}</dt><dd>{averageMs(totals.durationMs, totals.durationSamples)}</dd></div>
        <div><dt>{tr('平均首 Token')}</dt><dd>{averageMs(totals.firstTokenMs, totals.firstTokenSamples)}</dd></div>
      </dl><p>{tr('响应时间按实际有记录的请求加权，不以缺失记录补零。')}</p></article>
    </div>}

    <div className="pa-hours"><div className="pa-hours-head"><div><h4>{tr('小时用量')}</h4><span>{data.timeZone}
      {peak?.requests > 0 ? ` · ${tr('请求高峰')} ${String(peak.hour).padStart(2, '0')}:00 · ${count(peak.requests)} ${tr('次请求')}` : ''}</span></div>
      <div className="profit-segmented" role="group" aria-label={tr('小时图指标')}>
        <button aria-pressed={hourMetric === 'requests'} onClick={() => setHourMetric('requests')}>{tr('请求量')}</button>
        <button aria-pressed={hourMetric === 'revenue'} onClick={() => setHourMetric('revenue')}>{tr('计入金额')}</button>
      </div></div>
      <div className="pa-hour-chart" role="img" aria-label={`${tr('小时用量')} · ${hourMetric === 'requests' ? tr('请求量') : tr('计入金额')}`}>
        {analytics.hours.map((row) => <div key={row.hour} className="pa-hour-column" tabIndex={0}
          aria-label={`${String(row.hour).padStart(2, '0')}:00 · ${count(row.requests)} ${tr('次请求')} · ${money(row.revenue)}`}
          title={`${String(row.hour).padStart(2, '0')}:00 · ${count(row.requests)} ${tr('次请求')} · ${money(row.revenue)}`}>
          <div className="pa-hour-track"><i style={{ height: `${Math.max(0, row[hourMetric] / maxHour * 100)}%` }} /></div>
          <span>{row.hour % 3 === 0 ? `${String(row.hour).padStart(2, '0')}` : ''}</span>
        </div>)}
      </div>
    </div>
    <footer className="pa-note">{tr('模型优先按用户请求模型统计，历史记录回退到日志模型。余额消费包含充值与赠送额度，订阅为用量折算，均不代表现金实收。上游成本尚不能可靠匹配到单个模型或用户，因此不分摊展示其利润。')}</footer>
  </section>;
}
