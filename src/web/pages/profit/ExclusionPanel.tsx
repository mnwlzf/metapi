import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProfitExclusion, ProfitGroupOption, ProfitUserOption } from '../../../server/shared/profit.js';
import { api } from '../../api.js';
import { tr } from '../../i18n.js';
import { useIsMobile } from '../../components/useIsMobile.js';
import './exclusions.css';

/**
 * Exclusion config page.
 *
 * The unit of the decision is a group × user pair, and the catalog is the
 * platform's own group/user list — not today's usage report. A user who has not
 * spent anything yet must still be excludable, otherwise the first day you can
 * exclude them is the first day they already count as revenue.
 *
 * Saving is immediate: every toggle persists the whole pair list and the stats
 * side reads it back on its next request, so there is no draft state to forget.
 */

const SEARCH_DEBOUNCE_MS = 300;

function pairKey(pair: ProfitExclusion): string {
  return `${pair.groupId}:${pair.userId}`;
}

function samePairs(left: ProfitExclusion[], right: ProfitExclusion[]): boolean {
  if (left.length !== right.length) return false;
  const keys = new Set(right.map(pairKey));
  return left.every((pair) => keys.has(pairKey(pair)));
}

export default function ExclusionPanel() {
  const isMobile = useIsMobile();
  const queryClient = useQueryClient();
  const [groupSearch, setGroupSearch] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [activeGroupId, setActiveGroupId] = useState<number | null>(null);
  const [exclusions, setExclusions] = useState<ProfitExclusion[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState('');
  const savingRef = useRef(false);
  const pickedDefault = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(userSearch.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [userSearch]);

  const workspace = useQuery({
    queryKey: ['profit-exclusions', debouncedSearch],
    queryFn: () => api.getProfitExclusions(debouncedSearch),
    staleTime: 30_000,
  });
  const data = workspace.data;
  const groups = useMemo(() => data?.groups ?? [], [data]);
  const users = useMemo(() => data?.users ?? [], [data]);

  // Server state is the source of truth, but never yank a row out from under a
  // save that is still in flight.
  useEffect(() => {
    if (!data || savingRef.current) return;
    setExclusions((current) => (samePairs(current, data.exclusions) ? current : data.exclusions));
  }, [data]);

  // Open on the group that already carries exclusions, else the first one.
  useEffect(() => {
    if (pickedDefault.current || !data || data.status !== 'ok' || groups.length === 0) return;
    pickedDefault.current = true;
    const withPairs = groups.find((group) => data.exclusions.some((pair) => pair.groupId === group.groupId));
    setActiveGroupId((withPairs ?? groups[0]).groupId);
  }, [data, groups]);

  const countedIds = useMemo(() => new Set(data?.groupIds ?? []), [data]);
  const excludedCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const pair of exclusions) counts.set(pair.groupId, (counts.get(pair.groupId) ?? 0) + 1);
    return counts;
  }, [exclusions]);

  const activeGroup: ProfitGroupOption | null = groups.find((group) => group.groupId === activeGroupId) ?? null;
  const groupPairs = exclusions.filter((pair) => pair.groupId === activeGroupId);
  const excludedUserIds = new Set(groupPairs.map((pair) => pair.userId));
  const knownUserIds = new Set(users.map((user) => user.userId));
  // Only meaningful for a complete list: a search or a truncation hides users who
  // are still excluded, and calling those "missing" would invite double work.
  const orphans = !debouncedSearch && !data?.truncated
    ? groupPairs.filter((pair) => !knownUserIds.has(pair.userId))
    : [];

  const visibleGroups = useMemo(() => {
    const needle = groupSearch.trim().toLowerCase();
    if (!needle) return groups;
    return groups.filter((group) => group.name.toLowerCase().includes(needle) || String(group.groupId).includes(needle));
  }, [groups, groupSearch]);

  async function commit(next: ProfitExclusion[]) {
    const previous = exclusions;
    setExclusions(next);
    setSaving(true);
    savingRef.current = true;
    setError('');
    try {
      const saved = await api.saveProfitExclusions(next);
      setExclusions(saved.exclusions);
      setSavedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
      // The stats pages read the saved scope on mount; drop the cache so they
      // pick up the new definition instead of a stale list.
      void queryClient.invalidateQueries({ queryKey: ['profit-exclusions'] });
      void queryClient.invalidateQueries({ queryKey: ['profit-overview'] });
    } catch (caught) {
      setExclusions(previous);
      setError(caught instanceof Error ? caught.message : tr('保存失败'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function toggleUser(userId: number) {
    if (activeGroupId === null) return;
    const exists = excludedUserIds.has(userId);
    void commit(exists
      ? exclusions.filter((pair) => !(pair.groupId === activeGroupId && pair.userId === userId))
      : [...exclusions, { groupId: activeGroupId, userId }]);
  }

  function clearGroup() {
    if (activeGroupId === null) return;
    void commit(exclusions.filter((pair) => pair.groupId !== activeGroupId));
  }

  const saveState = saving
    ? tr('保存中…')
    : error
      ? error
      : savedAt
        ? `${tr('已保存')} ${savedAt}`
        : tr('更改会自动保存');

  const header = <header className="excl-header">
    <div className="excl-header-text">
      <p className="excl-eyebrow">PROFIT · EXCLUSIONS</p>
      <h2 className="excl-title">{tr('用户排除配置')}</h2>
      <p className="excl-subtitle">{tr('按分组排除用户：被排除的用户不计入该分组的下游消费。')}</p>
    </div>
    <div className="excl-header-actions">
      <span className={`excl-save${saving ? ' is-saving' : ''}${error ? ' is-error' : ''}`} role="status">{saveState}</span>
      <button type="button" className="btn btn-ghost btn-outline" disabled={workspace.isFetching} onClick={() => void workspace.refetch()}>
        {tr('重新读取')}
      </button>
      <Link className="btn btn-ghost btn-outline" to="/profit">{tr('返回盈亏分析')}</Link>
    </div>
  </header>;

  if (workspace.isLoading) {
    return <div className="excl-page">{header}
      <div className="excl-skeleton" aria-hidden="true">
        <span className="skeleton excl-skeleton-pane" />
        <span className="skeleton excl-skeleton-pane" />
      </div>
    </div>;
  }

  if (!data || data.status !== 'ok') {
    const unconfigured = !data || data.status === 'unconfigured';
    return <div className="excl-page">{header}
      <section className="excl-notice-card" role="status">
        <h3>{unconfigured ? tr('还没有连接下游数据库') : tr('读取下游数据库失败')}</h3>
        <p>{unconfigured
          ? tr('排除规则保存在本机，但分组与用户目录来自下游平台，需要先配置只读连接。')
          : tr('连接已配置但读取失败，请检查网络与只读账号权限后重试。')}</p>
        {data?.detail ? <code className="excl-detail">{data.detail}</code> : null}
        <div className="excl-notice-actions">
          <button type="button" className="btn btn-primary" onClick={() => void workspace.refetch()}>{tr('重试')}</button>
          <Link className="btn btn-ghost btn-outline" to="/profit?view=connection">{tr('去配置连接')}</Link>
        </div>
      </section>
    </div>;
  }

  const groupPane = <section className="excl-pane" aria-label={tr('全部分组')}>
    <header className="excl-pane-head">
      <h3>{tr('全部分组')}</h3>
      <span className="excl-count">{tr('{n} 个分组').replace('{n}', String(groups.length))}</span>
    </header>
    <div className="excl-search">
      <input className="input" type="search" value={groupSearch} aria-label={tr('搜索分组')}
        placeholder={tr('搜索分组名称或 ID')} onChange={(event) => setGroupSearch(event.target.value)} />
    </div>
    {visibleGroups.length === 0
      ? <p className="excl-pane-empty">{tr('没有匹配的分组')}</p>
      : <ul className="excl-group-list" role="listbox" aria-label={tr('分组列表')}>
        {visibleGroups.map((group) => {
          const excluded = excludedCounts.get(group.groupId) ?? 0;
          const claimed = countedIds.has(group.groupId);
          const selected = group.groupId === activeGroupId;
          return <li key={group.groupId}>
            <button type="button" role="option" aria-selected={selected}
              className={`excl-group${selected ? ' is-active' : ''}`} onClick={() => setActiveGroupId(group.groupId)}>
              <span className="excl-group-main">
                <span className="excl-group-name">{group.name}</span>
                <span className="excl-group-meta">#{group.groupId}{group.platform ? ` · ${group.platform}` : ''}</span>
              </span>
              <span className="excl-group-tags">
                {claimed ? <span className="excl-tag is-claimed">{tr('已归属')}</span> : <span className="excl-tag">{tr('未归属')}</span>}
                {excluded > 0 ? <span className="excl-tag is-excluded">{tr('已排除 {n}').replace('{n}', String(excluded))}</span> : null}
              </span>
            </button>
          </li>;
        })}
      </ul>}
  </section>;

  const userRows = users.map((user: ProfitUserOption) => {
    const excluded = excludedUserIds.has(user.userId);
    return <li key={user.userId}>
      <label className={`excl-user${excluded ? ' is-excluded' : ''}`}>
        <input type="checkbox" checked={excluded} disabled={saving}
          aria-label={`${user.name} ${tr('不计入')}`} onChange={() => toggleUser(user.userId)} />
        <span className="excl-user-main">
          <span className="excl-user-name">{user.name}</span>
          <span className="excl-user-meta">{user.email || `#${user.userId}`}</span>
        </span>
        <span className="excl-user-state">{excluded ? tr('不计入') : tr('计入')}</span>
      </label>
    </li>;
  });

  const selectedLabel = activeGroup ? activeGroup.name : tr('未选择分组');
  const usersPane = <section className="excl-pane" aria-label={tr('分组用户')}>
    <header className="excl-pane-head">
      <div className="excl-pane-heading">
        <h3>{selectedLabel}</h3>
        <span className="excl-pane-sub">
          {activeGroup
            ? tr('本组已排除 {n} 人').replace('{n}', String(groupPairs.length))
            : tr('选择一个分组开始配置')}
        </span>
      </div>
      <button type="button" className="btn btn-ghost btn-outline" disabled={saving || groupPairs.length === 0} onClick={clearGroup}>
        {tr('清空本组排除')}
      </button>
    </header>

    {activeGroup && !countedIds.has(activeGroup.groupId)
      ? <p className="excl-hint">{tr('该分组尚未归属。排除会立即保存，但要等它在盈亏分析里被勾选为归属后才影响金额。')}</p>
      : null}

    <div className="excl-search">
      <input className="input" type="search" value={userSearch} aria-label={tr('搜索用户')}
        placeholder={tr('搜索用户名或邮箱')} onChange={(event) => setUserSearch(event.target.value)} />
    </div>

    {!activeGroup
      ? <p className="excl-pane-empty">{tr('先选择一个分组')}</p>
      : users.length === 0
        ? <p className="excl-pane-empty">{debouncedSearch ? tr('没有匹配的用户') : tr('该平台还没有用户')}</p>
        : <ul className="excl-user-list">{userRows}</ul>}

    {orphans.length > 0
      ? <div className="excl-orphans">
        <p>{tr('另有 {n} 条排除记录不在当前用户列表中，可能已被删除。').replace('{n}', String(orphans.length))}</p>
        <ul>
          {orphans.map((pair) => <li key={pair.userId}>
            <code>#{pair.userId}</code>
            <button type="button" className="btn btn-link" onClick={() => toggleUser(pair.userId)}>{tr('移除')}</button>
          </li>)}
        </ul>
      </div>
      : null}

    <footer className="excl-pane-foot">
      <span>{data.truncated ? tr('用户较多，仅列出前 1000 个，请用搜索缩小范围。') : tr('排除按“分组 × 用户”保存，同一用户在其他分组不受影响。')}</span>
    </footer>
  </section>;

  const mobileGroupPicker = <label className="excl-mobile-picker">
    <span>{tr('分组')}</span>
    <select className="input" value={activeGroupId ?? ''} aria-label={tr('选择分组')}
      onChange={(event) => setActiveGroupId(Number(event.target.value))}>
      {groups.map((group) => <option key={group.groupId} value={group.groupId}>{group.name}</option>)}
    </select>
  </label>;

  return <div className="excl-page">
    {header}
    <div className={`excl-layout${isMobile ? ' is-mobile' : ''}`}>
      {isMobile ? <>{mobileGroupPicker}{usersPane}</> : <>{groupPane}{usersPane}</>}
    </div>
  </div>;
}
