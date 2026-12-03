import { tr } from '../../i18n.js';
import type { ProfitOverview } from '../../../server/shared/profit.js';
import { count, money, percent, profitTone, statusTone, when } from './profitModel.js';

/**
 * The headline block.
 *
 * One number matters — the margin — so it gets the space. Downstream and upstream
 * sit beside it as the two inputs, and everything that was left out of them is
 * spelled out underneath rather than hidden in a notice.
 */
export default function ProfitSummary({ data }: { data: ProfitOverview }) {
  const { upstream, downstream, profit } = data;
  const coverage = upstream.coverage;
  const tone = profitTone(profit.amount);
  const rangeDiffers = profit.low !== null && profit.high !== null && Math.abs(profit.high - profit.low) > 1e-9;
  const settled = data.mode === 'settled';

  return (
    <section className={`profit-hero is-${tone}`} aria-label={tr('盈亏总览')}>
      <div className="profit-hero-main">
        <span className="profit-hero-label">{tr('毛利')}</span>
        <strong className="profit-hero-value">{money(profit.amount)}</strong>
        <div className="profit-hero-meta">
          <span className={`profit-hero-pill is-${tone}`}>{percent(profit.margin)}</span>
          <span>{settled ? tr('结算口径') : tr('监控口径')}</span>
          {rangeDiffers && (
            <span className="profit-hero-range">
              {tr('区间')} {money(profit.low)} ～ {money(profit.high)}
            </span>
          )}
        </div>
      </div>

      <dl className="profit-hero-inputs">
        <div>
          <dt>{tr('下游计入金额')}</dt>
          <dd>{money(downstream.amount)}</dd>
          <small>
            {downstream.amount === null
              ? tr('未选择归属分组或未连接下游')
              : `${count(downstream.requests)} ${tr('次请求')}`}
          </small>
        </div>
        <div>
          <dt>{tr('上游消耗')}</dt>
          <dd>{money(upstream.amount)}</dd>
          <small>
            {coverage.total === 0
              ? tr('没有可统计的站点')
              : `${coverage.settled} / ${coverage.total} ${tr('个站点已结算')}`}
          </small>
        </div>
      </dl>

      <footer className="profit-hero-foot">
        <span>
          {tr('上游数据截至')} {upstream.oldestAsOf ? when(upstream.oldestAsOf) : '—'}
          {upstream.newestAsOf && upstream.newestAsOf !== upstream.oldestAsOf
            ? `（${tr('最新')} ${when(upstream.newestAsOf)}）`
            : ''}
        </span>
        {downstream.excluded > 0 && (
          <span>{tr('已排除其它来源')} {money(downstream.excluded)}</span>
        )}
        {downstream.excludedByUser > 0 && (
          <span>{tr('已排除指定用户')} {money(downstream.excludedByUser)}</span>
        )}
        {downstream.excludedByGroup > 0 && (
          <span>{tr('已整组排除')} {money(downstream.excludedByGroup)}</span>
        )}
        <span>{data.timeZone}</span>
      </footer>
    </section>
  );
}

/** Upstream only: the downstream side has no site dimension. */
export function ProfitSiteTable({ data }: { data: ProfitOverview }) {
  const rows = data.upstream.sites;
  if (rows.length === 0) {
    return <div className="profit-empty">{tr('没有可统计的站点，请先在站点管理中添加 sub2api 站点。')}</div>;
  }

  return (
    <div className="profit-table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>{tr('站点')}</th>
            <th className="profit-amount">{tr('上游消耗')}</th>
            <th>{tr('上游状态')}</th>
            <th>{tr('数据截至')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.siteId}>
              <td>{row.siteName}</td>
              <td className="profit-amount">{money(row.amount)}</td>
              <td>
                <span className={`profit-badge is-${statusTone(row.status)}`}>{statusLabel(row.status)}</span>
              </td>
              <td className="profit-muted">{row.asOf ? when(row.asOf) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function statusLabel(status: string): string {
  switch (status) {
    case 'settled': return tr('已结算');
    case 'in-day': return tr('进行中');
    case 'unsupported': return tr('不支持采集');
    case 'error': return tr('采集失败');
    default: return tr('未采集');
  }
}
