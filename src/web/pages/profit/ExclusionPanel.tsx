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
 * Decisions cover a whole group or a group × user pair, and the catalog is the
 * platform's own group/user list — not today's usage report. A user who has not
 * spent anything yet must still be excludable, otherwise the first day you can
 * exclude them is the first day they already count as revenue.
 *
 * Saving is immediate: every toggle persists the exclusion rules and the stats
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
  const [excludedGroupIds, setExcludedGroupIds] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [manualId, setManualId] = useState('');
  const [manualError, setManualError] = useState('');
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
    setExcludedGroupIds(data.excludedGroupIds ?? []);
  }, [data]);

  // Open on the group that already carries exclusions, else the first one.
  useEffect(() => {
    if (pickedDefault.current || !data || data.status !== 'ok') return;
    const configuredIds = new Set([...(data.excludedGroupIds ?? []), ...data.exclusions.map((pair) => pair.groupId)]);
    const known = groups.find((group) => configuredIds.has(group.groupId));
    const extra = [...configuredIds]
      .find((groupId) => !groups.some((group) => group.groupId === groupId));
    const first = known?.groupId ?? extra ?? groups[0]?.groupId ?? null;
    if (first === null) return;
    pickedDefault.current = true;
    setActiveGroupId(first);
  }, [data, groups]);

  const countedIds = useMemo(() => new Set(data?.groupIds ?? []), [data]);
  const excludedCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const pair of exclusions) counts.set(pair.groupId, (counts.get(pair.groupId) ?? 0) + 1);
    return counts;
  }, [exclusions]);

  // A saved pair can outlive the catalog (a group removed on the platform). It
  // stays listed so it can still be inspected and removed instead of lingering
  // invisibly in the settings row.
  const catalogIds = useMemo(() => new Set(groups.map((group) => group.groupId)), [groups]);
  const extraGroupIds = useMemo(() => [...new Set([...excludedGroupIds, ...exclusions.map((pair) => pair.groupId)])]
    .filter((groupId) => !catalogIds.has(groupId))
    .sort((left, right) => left - right), [exclusions, excludedGroupIds, catalogIds]);

  const activeGroup: ProfitGroupOption | null = groups.find((group) => group.groupId === activeGroupId)
    ?? (activeGroupId !== null && extraGroupIds.includes(activeGroupId)
      ? { groupId: activeGroupId, name: `#${activeGroupId}`, platform: null, status: null }
      : null);
  const groupPairs = exclusions.filter((pair) => pair.groupId === activeGroupId);
  const wholeGroupExcluded = activeGroupId !== null && excludedGroupIds.includes(activeGroupId);
  const excludedUserIds = new Set(groupPairs.map((pair) => pair.userId));
  const knownUserIds = new Set(users.map((user) => user.userId));
  // Only meaningful for a complete list: a search or a truncation hides users who
  // are still excluded, and calling those "missing" would invite double work.
  const orphans = !debouncedSearch && !data?.truncated
    ? groupPairs.filter((pair) => !knownUserIds.has(pair.userId))
    : [];

  const groupList = useMemo(() => {
    const needle = groupSearch.trim().toLowerCase();
    const catalog = groups
      .filter((group) => !needle || group.name.toLowerCase().includes(needle) || String(group.groupId).includes(needle))
      .map((group) => ({ ...group, extra: false as const }));
    const extra = extraGroupIds
      .filter((groupId) => !needle || String(groupId).includes(needle))
      .map((groupId) => ({ groupId, name: `#${groupId}`, platform: null, status: null, extra: true as const }));
    return [...catalog, ...extra];
  }, [groups, extraGroupIds, groupSearch]);

  async function commit(next: ProfitExclusion[], nextGroups?: number[]) {
    if (savingRef.current) return;
    const previous = exclusions;
    const previousGroups = excludedGroupIds;
    setExclusions(next);
    if (nextGroups) setExcludedGroupIds(nextGroups);
    setSaving(true);
    savingRef.current = true;
    setError('');
    try {
      const saved = nextGroups === undefined
        ? await api.saveProfitExclusions(next)
        : await api.saveProfitExclusions(next, nextGroups);
      setExclusions(saved.exclusions);
      setExcludedGroupIds(saved.excludedGroupIds ?? previousGroups);
      setSavedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
      // The stats pages read the saved scope on mount; drop the cache so they
      // pick up the new definition instead of a stale list.
      void queryClient.invalidateQueries({ queryKey: ['profit-exclusions'] });
      void queryClient.invalidateQueries({ queryKey: ['profit-overview'] });
    } catch (caught) {
      setExclusions(previous);
      setExcludedGroupIds(previousGroups);
      setError(caught instanceof Error ? caught.message : tr('保存失败'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function toggleUser(userId: number) {
    if (activeGroupId === null || wholeGroupExcluded) return;
    const exists = excludedUserIds.has(userId);
    void commit(exists
      ? exclusions.filter((pair) => !(pair.groupId === activeGroupId && pair.userId === userId))
      : [...exclusions, { groupId: activeGroupId, userId }]);
  }

  function clearGroup() {
    if (activeGroupId === null || wholeGroupExcluded) return;
    void commit(exclusions.filter((pair) => pair.groupId !== activeGroupId));
  }

  /**
   * A user id that the catalog cannot offer — a deleted account, or one created
   * after the list was read — still has to be excludable, otherwise "no usage
   * record yet" quietly becomes "cannot be configured".
   */
  function addManualUser() {
    if (activeGroupId === null || wholeGroupExcluded) return;
    const parsed = Number(manualId.trim());
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      setManualError(tr('请输入正整数 ID'));
      return;
    }
    if (excludedUserIds.has(parsed)) {
      setManualError(tr('该用户已在排除名单中'));
      return;
    }
    setManualError('');
    setManualId('');
    void commit([...exclusions, { groupId: activeGroupId, userId: parsed }]);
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
      <h2 className="excl-title">{tr('收入排除配置')}</h2>
      <p className="excl-subtitle">{tr('内部免费组可整组排除；混合分组只排除自己的用户，其他用户仍计入收入。规则对所有日期生效，原始记录保留。')}</p>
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
    {groupList.length === 0
      ? <p className="excl-pane-empty">{tr('没有匹配的分组')}</p>
      : <ul className="excl-group-list" role="listbox" aria-label={tr('分组列表')}>
        {groupList.map((group) => {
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
                {group.extra
                  ? <span className="excl-tag is-extra">{tr('目录外')}</span>
                  : claimed
                    ? <span className="excl-tag is-claimed">{tr('已归属')}</span>
                    : <span className="excl-tag">{tr('未归属')}</span>}
                {excludedGroupIds.includes(group.groupId)
                  ? <span className="excl-tag is-excluded">{tr('整组排除')}</span>
                  : excluded > 0 ? <span className="excl-tag is-excluded">{tr('已排除 {n}').replace('{n}', String(excluded))}</span> : null}
              </span>
            </button>
          </li>;
        })}
      </ul>}
  </section>;

  const userRows = users.map((user: ProfitUserOption) => {
    const excluded = wholeGroupExcluded || excludedUserIds.has(user.userId);
    return <li key={user.userId}>
      <label className={`excl-user${excluded ? ' is-excluded' : ''}`}>
        <input type="checkbox" checked={excluded} disabled={saving || wholeGroupExcluded}
          aria-label={`${user.name} ${tr('不计入')}`} onChange={() => toggleUser(user.userId)} />
        <span className="excl-user-main">
          <span className="excl-user-name">{user.name}</span>
          <span className="excl-user-meta">{user.email || `#${user.userId}`}</span>
        </span>
        <span className="excl-user-state">{wholeGroupExcluded ? tr('整组排除') : excluded ? tr('不计入') : tr('计入')}</span>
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
      <button type="button" className="btn btn-ghost btn-outline" disabled={saving || wholeGroupExcluded || groupPairs.length === 0} onClick={clearGroup}>
        {tr('清空本组排除')}
      </button>
    </header>

    {activeGroup && <div className="excl-group-rule">
      <label>
        <input type="checkbox" aria-label={tr('整组不计入收入')} checked={wholeGroupExcluded} disabled={saving}
          onChange={() => void commit(exclusions, wholeGroupExcluded
            ? excludedGroupIds.filter((id) => id !== activeGroupId)
            : [...excludedGroupIds, activeGroup.groupId])} />
        <span><strong>{tr('整组不计入收入')}</strong><small>{tr('适用于仅供自己使用的内部免费组，包含未来新增用户。关闭后恢复原有的组内用户排除名单。')}</small></span>
      </label>
      {wholeGroupExcluded && <p>{tr('本组所有消费均已排除，用户名单暂不可修改。原始请求与消费记录仍保留，不改变上游成本。')}</p>}
    </div>}

    {activeGroup && !countedIds.has(activeGroup.groupId)
      ? <p className="excl-hint">{tr('该分组尚未归属。排除会立即保存，但要等它在盈亏分析里被勾选为归属后才影响金额。')}</p>
      : null}

    {activeGroup && !catalogIds.has(activeGroup.groupId)
      ? <p className="excl-hint">{tr('该分组已不在平台目录中，仍可继续配置或清空已有的排除记录。')}</p>
      : null}

    <div className="excl-search">
      <input className="input" type="search" value={userSearch} aria-label={tr('搜索用户')}
        placeholder={tr('搜索用户名或邮箱')} onChange={(event) => setUserSearch(event.target.value)} />
    </div>

    {activeGroup
      ? <div className="excl-manual">
        <input className="input" type="number" min={1} inputMode="numeric" value={manualId} disabled={saving || wholeGroupExcluded}
          aria-label={tr('用户 ID')} placeholder={tr('用户 ID')}
          onChange={(event) => { setManualId(event.target.value); setManualError(''); }} />
        <button type="button" className="btn btn-ghost btn-outline" disabled={saving || wholeGroupExcluded} onClick={addManualUser}>
          {tr('添加')}
        </button>
      </div>
      : null}
    {manualError ? <p className="excl-manual-error" role="alert">{manualError}</p> : null}

    {!activeGroup
      ? <p className="excl-pane-empty">{tr('先选择一个分组')}</p>
      : users.length === 0
        ? <p className="excl-pane-empty">{debouncedSearch ? tr('没有匹配的用户') : tr('该平台还没有用户，可用上方输入框直接填用户 ID')}</p>
        : <ul className="excl-user-list">{userRows}</ul>}

    {orphans.length > 0
      ? <div className="excl-orphans">
        <p>{tr('另有 {n} 条排除记录不在当前用户列表中，可能已被删除。').replace('{n}', String(orphans.length))}</p>
        <ul>
          {orphans.map((pair) => <li key={pair.userId}>
            <code>#{pair.userId}</code>
            <button type="button" className="btn btn-link" disabled={saving || wholeGroupExcluded} onClick={() => toggleUser(pair.userId)}>{tr('移除')}</button>
          </li>)}
        </ul>
      </div>
      : null}

    <footer className="excl-pane-foot">
      <span>
        {data.truncated
          ? tr('用户较多，仅列出前 1000 个，请用搜索缩小范围。')
          : tr('整组排除优先于用户排除；规则对今日及历史日期生效，仅调整盈亏核算。')}
      </span>
    </footer>
  </section>;

  const mobileGroupPicker = <label className="excl-mobile-picker">
    <span>{tr('分组')}</span>
    <select className="input" value={activeGroupId ?? ''} aria-label={tr('选择分组')}
      onChange={(event) => setActiveGroupId(Number(event.target.value))}>
      {groupList.map((group) => <option key={group.groupId} value={group.groupId}>{group.name}</option>)}
    </select>
  </label>;

  return <div className="excl-page">
    {header}
    <div className={`excl-layout${isMobile ? ' is-mobile' : ''}`}>
      {isMobile ? <>{mobileGroupPicker}{usersPane}</> : <>{groupPane}{usersPane}</>}
    </div>
  </div>;
}
