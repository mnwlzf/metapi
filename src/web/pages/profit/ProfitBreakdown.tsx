import { MobileCard, MobileField } from '../../components/MobileCard.js';
import { tr } from '../../i18n.js';
import type { ProfitGroupRow, ProfitUserRow } from '../../../server/shared/profit.js';
import { count, money, share } from './profitModel.js';

type Common = { total: number | null; isMobile: boolean };

/**
 * Group breakdown doubles as the scope picker: ticking a group is how the operator
 * declares it as theirs. Groups with no id (`groupId === 0`) cannot be selected —
 * their spend has no owner and is always excluded.
 */
export function ProfitGroupTable({ groups, total, isMobile, onToggleGroup }: Common & {
  groups: ProfitGroupRow[];
  onToggleGroup: (groupId: number) => void;
}) {
  if (groups.length === 0) {
    return <div className="profit-empty">{tr('所选范围内没有分组消费记录。')}</div>;
  }
  if (isMobile) {
    return (
      <div className="profit-card-list">
        {groups.map((row) => (
          <MobileCard
            key={row.groupId}
            title={row.groupId === 0 ? tr('未归属分组') : row.groupName}
            headerActions={row.groupId === 0
              ? <span className="profit-badge is-muted">{tr('不可归属')}</span>
              : (
                <label className="profit-scope-toggle">
                  <input type="checkbox" checked={row.selected} onChange={() => onToggleGroup(row.groupId)} />
                  <span>{tr('归属')}</span>
                </label>
              )}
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
            <th>{tr('归属')}</th>
            <th>{tr('分组')}</th>
            <th>{tr('下游消费')}</th>
            <th>{tr('请求数')}</th>
            <th>{tr('占比')}</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((row) => (
            <tr key={row.groupId} className={row.selected ? 'is-selected' : undefined}>
              <td>
                {row.groupId === 0
                  ? <span className="profit-badge is-muted">{tr('不可归属')}</span>
                  : (
                    <input
                      type="checkbox"
                      checked={row.selected}
                      aria-label={`${row.groupName} ${tr('归属')}`}
                      onChange={() => onToggleGroup(row.groupId)}
                    />
                  )}
              </td>
              <td>{row.groupId === 0 ? tr('未归属分组') : row.groupName}</td>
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

/**
 * Per group × user rows: exclusion is decided for a pair, so the same account can
 * be excluded in one group and still count in another.
 */
export function ProfitUserTable({ users, total, isMobile, onToggleUser }: Common & {
  users: ProfitUserRow[];
  onToggleUser: (groupId: number, userId: number) => void;
}) {
  if (users.length === 0) {
    return <div className="profit-empty">{tr('所选范围内没有用户消费记录。')}</div>;
  }
  if (isMobile) {
    return (
      <div className="profit-card-list">
        {users.map((row) => (
          <MobileCard
            key={`${row.groupId}:${row.userId}`}
            title={row.userName}
            subtitle={row.groupName || `#${row.groupId}`}
            headerActions={(
              <label className="profit-scope-toggle">
                <input
                  type="checkbox"
                  checked={!row.excluded}
                  onChange={() => onToggleUser(row.groupId, row.userId)}
                />
                <span>{tr('计入')}</span>
              </label>
            )}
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
            <th>{tr('计入')}</th>
            <th>{tr('分组')}</th>
            <th>{tr('用户')}</th>
            <th>{tr('下游消费')}</th>
            <th>{tr('请求数')}</th>
            <th>{tr('占比')}</th>
          </tr>
        </thead>
        <tbody>
          {users.map((row) => (
            <tr key={`${row.groupId}:${row.userId}`} className={row.excluded ? 'is-excluded' : undefined}>
              <td>
                <input
                  type="checkbox"
                  checked={!row.excluded}
                  aria-label={`${row.groupName} ${row.userName} ${tr('计入')}`}
                  onChange={() => onToggleUser(row.groupId, row.userId)}
                />
              </td>
              <td>{row.groupName || `#${row.groupId}`}</td>
              <td>{row.userName}</td>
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
