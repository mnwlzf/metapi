import { tr } from '../../i18n.js';
import type { ProfitOverview } from '../../../server/shared/profit.js';
import { count, money, percent, profitTone, statusTone, when } from './profitModel.js';

function Metric({ label, value, detail, tone = 'muted' }: { label: string; value: string; detail: string; tone?: string }) {
  return (
    <div className={`card profit-metric is-${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}

export default function ProfitSummary({ data }: { data: ProfitOverview }) {
  const { upstream, downstream, profit } = data;
  const coverage = upstream.coverage;
  const profitToneValue = profitTone(profit.amount);
  const rangeDiffers = profit.low !== null && profit.high !== null && Math.abs(profit.high - profit.low) > 1e-9;

  return (
    <>
      <div className="profit-metric-grid">
        <Metric
          label={tr('下游消费')}
          value={money(downstream.amount)}
          detail={downstream.requests === null ? tr('未连接下游数据库') : `${count(downstream.requests)} ${tr('次请求')}`}
        />
        <Metric
          label={tr('上游消耗')}
          value={money(upstream.amount)}
          detail={coverage.total === 0 ? tr('没有可统计的站点') : `${coverage.settled} / ${coverage.total} ${tr('个站点已结算')}`}
        />
        <Metric
          label={tr('毛利')}
          value={money(profit.amount)}
          detail={data.mode === 'settled' ? tr('结算口径') : tr('监控口径')}
          tone={profitToneValue}
        />
        <Metric label={tr('毛利率')} value={percent(profit.margin)} detail={tr('毛利 ÷ 下游消费')} />
      </div>

      {rangeDiffers && (
        <div className="profit-range-line">
          {tr('今日上游仍在增长，毛利区间')} <strong>{money(profit.low)}</strong> ～ <strong>{money(profit.high)}</strong>
          <span>{tr('下界按当前速率补齐，上界为未补齐值')}</span>
        </div>
      )}

      <div className="profit-asof-line">
        <span>
          {tr('上游数据截至')} {upstream.oldestAsOf ? when(upstream.oldestAsOf) : '—'}
          {upstream.newestAsOf && upstream.newestAsOf !== upstream.oldestAsOf
            ? `（${tr('最新')} ${when(upstream.newestAsOf)}）`
            : ''}
        </span>
        <span>{tr('统计时区')} {data.timeZone}</span>
      </div>
    </>
  );
}

export function ProfitSiteTable({ data }: { data: ProfitOverview }) {
  const downstreamBySite = new Map(data.downstream.sites.map((site) => [site.siteId, site]));
  const rows = data.upstream.sites.length > 0
    ? data.upstream.sites
    : data.downstream.sites.map((site) => ({
      siteId: site.siteId,
      siteName: site.siteName,
      amount: null as number | null,
      status: 'missing' as const,
      asOf: null as string | null,
      detail: site.detail,
    }));

  if (rows.length === 0) {
    return <div className="profit-empty">{tr('没有可统计的站点，请先在站点管理中添加 sub2api 站点。')}</div>;
  }

  return (
    <div className="profit-table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>{tr('站点')}</th>
            <th>{tr('下游消费')}</th>
            <th>{tr('上游消耗')}</th>
            <th>{tr('毛利')}</th>
            <th>{tr('上游状态')}</th>
            <th>{tr('下游状态')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const downstream = downstreamBySite.get(row.siteId);
            const downAmount = downstream?.amount ?? null;
            const upAmount = row.amount;
            const siteProfit = downAmount === null || upAmount === null ? null : downAmount - upAmount;
            return (
              <tr key={row.siteId}>
                <td>{row.siteName}</td>
                <td className="profit-amount">{money(downAmount)}</td>
                <td className="profit-amount">{money(upAmount)}</td>
                <td className={`profit-amount is-${profitTone(siteProfit)}`}>{money(siteProfit)}</td>
                <td>
                  <span className={`profit-badge is-${statusTone(row.status)}`}>{statusLabel(row.status)}</span>
                </td>
                <td>
                  <span className={`profit-badge is-${statusTone(downstream?.status ?? 'missing')}`}>
                    {downstream?.status === 'ok' && downstream.source === 'archive'
                      ? tr('已归档')
                      : downstreamStatusLabel(downstream?.status ?? 'unconfigured')}
                  </span>
                </td>
              </tr>
            );
          })}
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

function downstreamStatusLabel(status: string): string {
  switch (status) {
    case 'ok': return tr('已连接');
    case 'error': return tr('连接失败');
    default: return tr('未配置');
  }
}
