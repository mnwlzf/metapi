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
            {row.excluded && <MobileField label={tr('收入规则')} value={tr('整组排除')} />}
            <MobileField label={tr('下游消费')} value={money(row.downstream)} />
            <MobileField label={tr('计入收入')} value={money(row.revenue)} />
            <MobileField label={tr('请求数')} value={count(row.requests)} />
            <MobileField label={tr('占比')} value={row.excluded || !row.selected ? '—' : share(row.revenue, total)} />
          </MobileCard>
        ))}
      </div>
    );
  }
  return (
    <div className="profit-table-wrap">
      <table className="data-table profit-table">
        <thead>
          <tr>
            <th className="profit-col-tight">{tr('归属')}</th>
            <th>{tr('分组')}</th>
            <th className="profit-amount">{tr('下游消费')}</th>
            <th className="profit-amount">{tr('计入收入')}</th>
            <th className="profit-amount">{tr('请求数')}</th>
            <th className="profit-col-share">{tr('占比')}</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((row) => (
            <tr
              key={row.groupId}
              className={row.excluded ? 'is-excluded' : row.selected ? 'is-selected' : undefined}
              onClick={() => { if (row.groupId !== 0) onToggleGroup(row.groupId); }}
            >
              <td className="profit-col-tight">
                {row.groupId === 0
                  ? <span className="profit-badge is-muted">{tr('不可归属')}</span>
                  : (
                    <input
                      type="checkbox"
                      checked={row.selected}
                      aria-label={`${row.groupName} ${tr('归属')}`}
                      onChange={() => onToggleGroup(row.groupId)}
                      onClick={(event) => event.stopPropagation()}
                    />
                  )}
              </td>
              <td>{row.groupId === 0 ? tr('未归属分组') : row.groupName}{row.excluded && <span className="profit-badge is-muted">{tr('整组排除')}</span>}</td>
              <td className="profit-amount">{money(row.downstream)}</td>
              <td className="profit-amount">{money(row.revenue)}</td>
              <td className="profit-amount profit-muted">{count(row.requests)}</td>
              <td className="profit-col-share">
                <div className="profit-share">
                  <span style={{ width: `${total && total > 0 ? Math.min(100, (row.revenue / total) * 100) : 0}%` }} />
                </div>
                <small>{row.excluded || !row.selected ? '—' : share(row.revenue, total)}</small>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Users grouped under their group.
 *
 * A flat table repeats the group name on every row and hides which group a
 * decision affects. Grouping makes the unit of the decision explicit — exclusions
 * are per group × user — and shows each group's subtotal.
 */
export function ProfitUsersByGroup({ users, total, isMobile, onToggleUser }: Common & {
  users: ProfitUserRow[];
  onToggleUser: (groupId: number, userId: number) => void;
}) {
  if (users.length === 0) {
    return <div className="profit-empty">{tr('所选范围内没有用户消费记录。')}</div>;
  }

  const byGroup = new Map<number, { name: string; rows: ProfitUserRow[]; excluded: number }>();
  for (const row of users) {
    const entry = byGroup.get(row.groupId) ?? { name: row.groupName || `#${row.groupId}`, rows: [], excluded: 0 };
    entry.rows.push(row);
    if (row.excluded) entry.excluded += 1;
    byGroup.set(row.groupId, entry);
  }
  const sections = [...byGroup.entries()].sort((left, right) => (
    right[1].rows.reduce((sum, row) => sum + row.downstream, 0)
    - left[1].rows.reduce((sum, row) => sum + row.downstream, 0)
  ));

  if (isMobile) {
    return (
      <div className="profit-card-list">
        {sections.map(([groupId, entry]) => (
          <div key={groupId} className="profit-user-group">
            <h4>
              {entry.name}
              <span>{money(entry.rows.reduce((sum, row) => sum + (row.excluded ? 0 : row.downstream), 0))}</span>
            </h4>
            {entry.rows.map((row) => (
              <MobileCard
                key={`${row.groupId}:${row.userId}`}
                title={row.userName}
                headerActions={(
                  <label className="profit-scope-toggle">
                    <input
                      type="checkbox"
                      checked={!row.excluded}
                      disabled={row.excludedByGroup}
                      onChange={() => onToggleUser(row.groupId, row.userId)}
                    />
                    <span>{row.excludedByGroup ? tr('整组排除') : tr('计入')}</span>
                  </label>
                )}
              >
                <MobileField label={tr('下游消费')} value={money(row.downstream)} />
                <MobileField label={tr('请求数')} value={count(row.requests)} />
              </MobileCard>
            ))}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="profit-user-groups">
      {sections.map(([groupId, entry]) => {
        const subtotal = entry.rows.reduce((sum, row) => sum + (row.excluded ? 0 : row.downstream), 0);
        const counted = entry.rows.filter((row) => !row.excluded);
        return (
          <details key={groupId} className="profit-user-section" open={sections.length <= 3}>
            <summary>
              <span className="profit-user-section-name">{entry.name}</span>
              <span className="profit-user-section-meta">
                {counted.length} / {entry.rows.length} {tr('个用户计入')}
                {entry.excluded > 0 && ` · ${entry.excluded} ${tr('个已排除')}`}
              </span>
              <span className="profit-amount">{money(subtotal)}</span>
              <span className="profit-muted">{share(subtotal, total)}</span>
            </summary>
            <div className="profit-table-wrap">
              <table className="data-table profit-table">
                <thead>
                  <tr>
                    <th className="profit-col-tight">{tr('计入')}</th>
                    <th>{tr('用户')}</th>
                    <th className="profit-amount">{tr('下游消费')}</th>
                    <th className="profit-amount">{tr('请求数')}</th>
                  </tr>
                </thead>
                <tbody>
                  {entry.rows.map((row) => (
                    <tr key={`${row.groupId}:${row.userId}`} className={row.excluded ? 'is-excluded' : undefined}>
                      <td className="profit-col-tight">
                        <input
                          type="checkbox"
                          checked={!row.excluded}
                          disabled={row.excludedByGroup}
                          aria-label={`${entry.name} ${row.userName} ${tr('计入')}`}
                          onChange={() => onToggleUser(row.groupId, row.userId)}
                        />
                      </td>
                      <td>{row.userName}{row.excludedByGroup && <span className="profit-badge is-muted">{tr('整组排除')}</span>}</td>
                      <td className="profit-amount">{money(row.downstream)}</td>
                      <td className="profit-amount profit-muted">{count(row.requests)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        );
      })}
    </div>
  );
}
