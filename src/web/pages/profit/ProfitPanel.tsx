import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import ResponsiveFilterPanel from '../../components/ResponsiveFilterPanel.js';
import { useIsMobile } from '../../components/useIsMobile.js';
import { tr } from '../../i18n.js';
import type { ProfitGroupOption, ProfitNotice, ProfitOverview, ProfitUserOption } from '../../../server/shared/profit.js';
import MultiSelect, { type MultiSelectOption } from './MultiSelect.js';
import ProfitSummary, { ProfitSiteTable } from './ProfitSummary.js';
import { ProfitGroupTable, ProfitUserTable } from './ProfitBreakdown.js';
import ProfitConnectionSettings from './ProfitConnectionSettings.js';
import {
  PROFIT_TABS,
  dayInZone,
  joinIds,
  money,
  parseIds,
  parseProfitTab,
  shiftDay,
  tabMode,
  tabUsesFilters,
  type ProfitTab,
} from './profitModel.js';
import './profit.css';

const TAB_LABELS: Record<ProfitTab, () => string> = {
  today: () => tr('今日盈亏'),
  settled: () => tr('历史结算'),
  groups: () => tr('分组明细'),
  users: () => tr('用户明细'),
  connection: () => tr('数据连接'),
};

/**
 * The profit workspace.
 *
 * Five tabs keep the areas apart: two answer "did we make money" (today is a
 * moving target, a settled day is exact), two break the downstream side down by
 * group and user, and one holds the per-site read-only database connections.
 */
export default function ProfitPanel() {
  const isMobile = useIsMobile();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<ProfitOverview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [groups, setGroups] = useState<ProfitGroupOption[]>([]);
  const [users, setUsers] = useState<ProfitUserOption[]>([]);

  const tab = parseProfitTab(params.get('tab'));
  const day = params.get('day') || '';
  const siteIds = useMemo(() => parseIds(params.get('siteIds')), [params]);
  const groupIds = useMemo(() => parseIds(params.get('groupIds')), [params]);
  const userIds = useMemo(() => parseIds(params.get('userIds')), [params]);

  const change = useCallback((next: Record<string, string | number[] | undefined>) => {
    const merged = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      const text = Array.isArray(value) ? joinIds(value) : value;
      if (text) merged.set(key, String(text));
      else merged.delete(key);
    }
    setParams(merged, { replace: true });
  }, [params, setParams]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const overview = await api.getProfitOverview({
        mode: tabMode(tab),
        day: tab === 'settled' && day ? day : undefined,
        siteIds,
        groupIds,
        userIds,
      });
      setData(overview);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : tr('读取盈亏数据失败'));
    } finally {
      setLoading(false);
    }
  }, [tab, day, siteIds, groupIds, userIds]);

  useEffect(() => { void load(); }, [load]);

  // Picker options come from each site's own database; unconfigured sites simply
  // contribute nothing instead of failing the whole picker.
  const pickerSiteIds = useMemo(() => {
    if (siteIds.length > 0) return siteIds;
    return data ? [...new Set(data.downstream.sites.map((site) => site.siteId))] : [];
  }, [siteIds, data]);

  useEffect(() => {
    if (tab === 'connection' || pickerSiteIds.length === 0) {
      setGroups([]);
      setUsers([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      const results = await Promise.all(pickerSiteIds.map(async (siteId) => {
        try {
          return await api.getProfitDimensions(siteId);
        } catch {
          return { groups: [], users: [] };
        }
      }));
      if (cancelled) return;
      setGroups(results.flatMap((result) => result.groups ?? []));
      setUsers(results.flatMap((result) => result.users ?? []));
    })();
    return () => { cancelled = true; };
  }, [tab, pickerSiteIds]);

  const siteOptions: MultiSelectOption[] = useMemo(() => {
    const seen = new Map<number, string>();
    for (const site of data?.downstream.sites ?? []) seen.set(site.siteId, site.siteName);
    for (const site of data?.upstream.sites ?? []) if (!seen.has(site.siteId)) seen.set(site.siteId, site.siteName);
    return [...seen.entries()].map(([id, label]) => ({ id, label }));
  }, [data]);

  const groupOptions: MultiSelectOption[] = useMemo(() => groups.map((group) => ({
    id: group.groupId,
    label: group.name,
    hint: group.platform || undefined,
  })), [groups]);

  const userOptions: MultiSelectOption[] = useMemo(() => users.map((user) => ({
    id: user.userId,
    label: user.name,
    hint: user.email || undefined,
  })), [users]);

  const configuredCount = data?.downstream.configuredSites ?? 0;
  const totalSites = data?.downstream.totalSites ?? 0;
  // Settlement only exists for days that have ended, so the picker is capped at
  // yesterday regardless of which day is currently displayed.
  const latestSettledDay = data ? shiftDay(dayInZone(data.timeZone), -1) : '';
  const connectionSites = useMemo(() => (
    data
      ? (data.upstream.sites.length > 0 ? data.upstream.sites : data.downstream.sites)
        .map((site) => ({ siteId: site.siteId, siteName: site.siteName }))
      : []
  ), [data]);

  const filterBar = (
    <div className="profit-filters">
      <MultiSelect
        label={tr('站点')}
        options={siteOptions}
        selected={siteIds}
        onChange={(next) => change({ siteIds: next, groupIds: [], userIds: [] })}
        emptyText={tr('暂无可选站点')}
      />
      <MultiSelect
        label={tr('分组')}
        options={groupOptions}
        selected={groupIds}
        onChange={(next) => change({ groupIds: next })}
        emptyText={configuredCount === 0 ? tr('未配置下游数据库，暂无分组') : tr('该站点暂无分组')}
        searchable
        searchPlaceholder={tr('搜索分组')}
      />
      <MultiSelect
        label={tr('用户')}
        options={userOptions}
        selected={userIds}
        onChange={(next) => change({ userIds: next })}
        emptyText={configuredCount === 0 ? tr('未配置下游数据库，暂无用户') : tr('该站点暂无用户')}
        searchable
        searchPlaceholder={tr('搜索用户')}
      />
      {tab === 'settled' && (
        <label className="profit-day-field">
          <span>{tr('结算日期')}</span>
          <input
            type="date"
            value={day || latestSettledDay}
            max={latestSettledDay}
            onChange={(event) => change({ day: event.target.value })}
          />
        </label>
      )}
      {(siteIds.length > 0 || groupIds.length > 0 || userIds.length > 0) && (
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => change({ siteIds: [], groupIds: [], userIds: [] })}
        >
          {tr('清除筛选')}
        </button>
      )}
    </div>
  );

  return (
    <div className="profit-workspace">
      <header className="profit-header">
        <div>
          <div className="profit-eyebrow">PROFIT</div>
          <h2>{tr('盈亏分析')}</h2>
          <p>
            {tr('上游为各站点实际消耗，下游为 sub2api 记录的实际扣除，差额即毛利。')}
            {data ? <span> · USD · {data.timeZone}</span> : null}
          </p>
        </div>
        <div className="profit-header-actions">
          <button type="button" className="btn btn-ghost" disabled={loading} onClick={() => void load()}>
            {loading ? tr('读取中…') : tr('刷新')}
          </button>
        </div>
      </header>

      <nav className="profit-tabs" aria-label={tr('盈亏分析功能区')}>
        {PROFIT_TABS.map((item) => (
          <button
            key={item}
            type="button"
            aria-current={tab === item ? 'page' : undefined}
            onClick={() => change({ tab: item })}
          >
            {TAB_LABELS[item]()}
          </button>
        ))}
      </nav>

      {tabUsesFilters(tab) && (
        isMobile ? (
          <ResponsiveFilterPanel
            isMobile
            mobileOpen={filtersOpen}
            onMobileOpen={() => setFiltersOpen(true)}
            onMobileClose={() => setFiltersOpen(false)}
            mobileTitle={tr('盈亏筛选')}
            mobileContent={filterBar}
          />
        ) : filterBar
      )}

      {error && (
        <div role="alert" className="profit-notice is-error">
          {error}
          <button type="button" className="btn btn-ghost" onClick={() => void load()}>{tr('重试')}</button>
        </div>
      )}

      {data && <Notices notices={data.notices} />}

      {!data && !error && <div className="card profit-empty">{tr('正在读取盈亏数据…')}</div>}

      {data && tab === 'connection' && (
        <ProfitConnectionSettings
          sites={connectionSites}
          onChanged={() => void load()}
        />
      )}

      {data && tabUsesFilters(tab) && (
        <>
          {tab !== 'groups' && tab !== 'users' && <ProfitSummary data={data} />}
          {tab === 'today' && <section className="card profit-section"><ProfitSiteTable data={data} /></section>}
          {tab === 'settled' && <section className="card profit-section"><ProfitSiteTable data={data} /></section>}
          {tab === 'groups' && (
            <section className="card profit-section">
              <div className="profit-section-header">
                <div>
                  <h3>{tr('分组明细')}</h3>
                  <p>{tr('按 sub2api 分组汇总下游消费，可多选筛选；未归属分组为缺少分组标识的用量。')}</p>
                </div>
                <span className="profit-total-chip">{tr('合计')} {money(data.downstream.amount)}</span>
              </div>
              <ProfitGroupTable groups={data.groups} total={data.downstream.amount} isMobile={isMobile} />
            </section>
          )}
          {tab === 'users' && (
            <section className="card profit-section">
              <div className="profit-section-header">
                <div>
                  <h3>{tr('用户明细')}</h3>
                  <p>{tr('按 sub2api 用户汇总下游消费，可多选筛选。')}</p>
                </div>
                <span className="profit-total-chip">{tr('合计')} {money(data.downstream.amount)}</span>
              </div>
              <ProfitUserTable users={data.users} total={data.downstream.amount} isMobile={isMobile} />
            </section>
          )}
          <footer className="profit-footer">
            <span>
              {tr('下游覆盖')} {configuredCount} / {totalSites} {tr('个站点')}
            </span>
            <span>{tr('今日为监控口径，历史结算为日终重拉后的准确值。')}</span>
          </footer>
        </>
      )}
    </div>
  );
}

function Notices({ notices }: { notices: ProfitNotice[] }) {
  if (notices.length === 0) return null;
  return (
    <div className="profit-notices">
      {notices.map((notice, index) => (
        <div key={`${notice.code}:${notice.siteId ?? index}`} className={`profit-notice is-${notice.level}`}>
          {noticeText(notice.code)}
          {notice.detail ? ` · ${notice.detail}` : ''}
        </div>
      ))}
    </div>
  );
}

function noticeText(code: ProfitNotice['code']): string {
  switch (code) {
    case 'downstream-db-unconfigured': return tr('尚未配置下游数据库，下游消费与毛利暂不可计算。可在“数据连接”中配置。');
    case 'downstream-db-error': return tr('部分站点的下游数据库连接失败，相关金额按未知处理。');
    case 'upstream-not-collected': return tr('部分站点当天还没有上游采集数据，上游金额只包含已采集部分。');
    case 'upstream-in-day': return tr('今日上游仍在增长，毛利为区间估算。');
    case 'upstream-partial-coverage': return tr('部分站点的上游数据在日终前采集，金额可能偏低。');
    case 'upstream-unsupported-platform': return tr('部分站点不支持消费采集，未计入上游金额。');
    case 'downstream-unattributed': return tr('存在未归属分组的消费，已计入合计但不出现在分组明细中。');
    case 'profit-archived': return tr('部分日期已使用本地归档数据（上游站点可能已清理日志），明细仍可查看。');
    default: return tr('没有可统计的站点。');
  }
}
