import { MobileCard, MobileField } from '../../components/MobileCard.js';
import { tr } from '../../i18n.js';
import type { ProfitGroupRow, ProfitUserRow } from '../../../server/shared/profit.js';
import { count, money, share } from './profitModel.js';

type Common = { total: number | null; isMobile: boolean };

export function ProfitGroupTable({ groups, total, isMobile }: Common & { groups: ProfitGroupRow[] }) {
  if (groups.length === 0) {
    return <div className="profit-empty">{tr('所选范围内没有分组消费记录。')}</div>;
  }
  if (isMobile) {
    return (
      <div className="profit-card-list">
        {groups.map((row) => (
          <MobileCard
            key={`${row.siteId}:${row.groupId ?? 'none'}`}
            title={row.groupId === null ? tr('未归属分组') : row.groupName}
            subtitle={`${tr('站点')} ${row.siteId}`}
          >
            <MobileField label={tr('下游消费')} value={money(row.downstream)} />
            <MobileField label={tr('请求数')} value={count(row.requests)} />
            <MobileField label={tr('占比')} value={share(row.downstream, total)} />
          </MobileCard>
        ))}
      </div>
    );
  }
  return (
    <div className="profit-table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>{tr('分组')}</th>
            <th>{tr('下游消费')}</th>
            <th>{tr('请求数')}</th>
            <th>{tr('占比')}</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((row) => (
            <tr key={`${row.siteId}:${row.groupId ?? 'none'}`}>
              <td>
                {row.groupId === null ? tr('未归属分组') : row.groupName}
                <small className="profit-cell-meta">{tr('站点')} {row.siteId}</small>
              </td>
              <td className="profit-amount">{money(row.downstream)}</td>
              <td>{count(row.requests)}</td>
              <td>
                <div className="profit-share">
                  <span style={{ width: `${total && total > 0 ? Math.min(100, (row.downstream / total) * 100) : 0}%` }} />
                </div>
                {share(row.downstream, total)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ProfitUserTable({ users, total, isMobile }: Common & { users: ProfitUserRow[] }) {
  if (users.length === 0) {
    return <div className="profit-empty">{tr('所选范围内没有用户消费记录。')}</div>;
  }
  if (isMobile) {
    return (
      <div className="profit-card-list">
        {users.map((row) => (
          <MobileCard key={`${row.siteId}:${row.userId}`} title={row.userName} subtitle={`${tr('站点')} ${row.siteId}`}>
            <MobileField label={tr('下游消费')} value={money(row.downstream)} />
            <MobileField label={tr('请求数')} value={count(row.requests)} />
            <MobileField label={tr('占比')} value={share(row.downstream, total)} />
          </MobileCard>
        ))}
      </div>
    );
  }
  return (
    <div className="profit-table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>{tr('用户')}</th>
            <th>{tr('下游消费')}</th>
            <th>{tr('请求数')}</th>
            <th>{tr('占比')}</th>
          </tr>
        </thead>
        <tbody>
          {users.map((row) => (
            <tr key={`${row.siteId}:${row.userId}`}>
              <td>
                {row.userName}
                <small className="profit-cell-meta">{tr('站点')} {row.siteId}</small>
              </td>
              <td className="profit-amount">{money(row.downstream)}</td>
              <td>{count(row.requests)}</td>
              <td>
                <div className="profit-share">
                  <span style={{ width: `${total && total > 0 ? Math.min(100, (row.downstream / total) * 100) : 0}%` }} />
                </div>
                {share(row.downstream, total)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
