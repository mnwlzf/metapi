import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
 * Upstream is metapi's own sites; downstream is the single shared platform. The
 * group selection is not a filter — it defines which of that platform's groups are
 * ours — so it is persisted and reused on every visit.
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
  const [scopeReady, setScopeReady] = useState(false);
  const scopeBootstrapped = useRef(false);

  const tab = parseProfitTab(params.get('tab'));
  const day = params.get('day') || '';
  const groupIds = useMemo(() => parseIds(params.get('groupIds')), [params]);
  const userIds = useMemo(() => parseIds(params.get('userIds')), [params]);

  const merge = useCallback((next: Record<string, string | number[] | undefined>) => {
    const merged = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      const text = Array.isArray(value) ? joinIds(value) : value;
      if (text) merged.set(key, String(text));
      else merged.delete(key);
    }
    setParams(merged, { replace: true });
  }, [params, setParams]);

  // First visit: adopt the saved scope so the page opens on the right numbers.
  useEffect(() => {
    if (scopeBootstrapped.current) return;
    scopeBootstrapped.current = true;
    if (params.has('groupIds')) { setScopeReady(true); return; }
    void (async () => {
      try {
        const scope = await api.getProfitScope();
        if (scope.groupIds.length > 0) {
          merge({
            groupIds: scope.groupIds,
            userIds: scope.userIds.length > 0 ? scope.userIds : undefined,
          });
        }
      } catch {
        // A missing scope is not an error; the page simply asks for one.
      } finally {
        setScopeReady(true);
      }
    })();
    // Intentionally once per mount: the saved scope is only a starting point.
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const overview = await api.getProfitOverview({
        mode: tabMode(tab),
        day: tab === 'settled' && day ? day : undefined,
        groupIds,
        userIds,
      });
      setData(overview);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : tr('读取盈亏数据失败'));
    } finally {
      setLoading(false);
    }
  }, [tab, day, groupIds, userIds]);

  useEffect(() => {
    if (!scopeReady) return;
    void load();
  }, [scopeReady, load]);

  // Pickers come from the downstream platform; unconfigured simply yields nothing.
  useEffect(() => {
    if (tab === 'connection') return;
    let cancelled = false;
    void (async () => {
      try {
        const dimensions = await api.getProfitDimensions();
        if (cancelled) return;
        setGroups(dimensions.groups ?? []);
        setUsers(dimensions.users ?? []);
      } catch {
        if (!cancelled) { setGroups([]); setUsers([]); }
      }
    })();
    return () => { cancelled = true; };
  }, [tab]);

  const persistScope = useCallback((next: { groupIds: number[]; userIds: number[] }) => {
    void api.saveProfitScope(next).catch(() => undefined);
  }, []);

  const setGroupScope = useCallback((next: number[]) => {
    merge({ groupIds: next });
    persistScope({ groupIds: next, userIds });
  }, [merge, persistScope, userIds]);

  const toggleGroup = useCallback((groupId: number) => {
    if (groupId === 0) return;
    setGroupScope(groupIds.includes(groupId)
      ? groupIds.filter((id) => id !== groupId)
      : [...groupIds, groupId].sort((left, right) => left - right));
  }, [groupIds, setGroupScope]);

  const setUserScope = useCallback((next: number[]) => {
    merge({ userIds: next });
    persistScope({ groupIds, userIds: next });
  }, [merge, persistScope, groupIds]);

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

  const latestSettledDay = data ? shiftDay(dayInZone(data.timeZone), -1) : '';
  const configured = data?.downstream.configured ?? false;
  const scoped = groupIds.length > 0;

  const filterBar = (
    <div className="profit-filters">
      <MultiSelect
        label={tr('归属分组')}
        options={groupOptions}
        selected={groupIds}
        onChange={setGroupScope}
        emptyText={configured ? tr('该平台暂无分组') : tr('未配置下游数据库，暂无分组')}
        searchable
        searchPlaceholder={tr('搜索分组')}
      />
      <MultiSelect
        label={tr('用户')}
        options={userOptions}
        selected={userIds}
        onChange={setUserScope}
        emptyText={configured ? tr('该平台暂无用户') : tr('未配置下游数据库，暂无用户')}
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
            onChange={(event) => merge({ day: event.target.value })}
          />
        </label>
      )}
      {(scoped || userIds.length > 0) && (
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => { merge({ groupIds: [], userIds: [] }); persistScope({ groupIds: [], userIds: [] }); }}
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
            {tr('上游为各站点实际消耗，下游为下游平台归属分组内的用户实扣，差额即毛利。')}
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
            onClick={() => merge({ tab: item })}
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
        <ProfitConnectionSettings onChanged={() => void load()} />
      )}

      {data && tabUsesFilters(tab) && (
        <>
          {tab !== 'groups' && tab !== 'users' && <ProfitSummary data={data} />}

          {(tab === 'today' || tab === 'settled') && (
            <section className="card profit-section">
              <div className="profit-section-header">
                <div>
                  <h3>{tr('上游站点明细')}</h3>
                  <p>{tr('上游是 metapi 自己的站点，成本按站点统计。')}</p>
                </div>
              </div>
              <ProfitSiteTable data={data} />
            </section>
          )}

          {tab === 'groups' && (
            <section className="card profit-section">
              <div className="profit-section-header">
                <div>
                  <h3>{tr('分组明细与归属')}</h3>
                  <p>{tr('勾选属于你的分组；未勾选的分组来自其它来源，会被排除在毛利之外。')}</p>
                </div>
                <span className="profit-total-chip">{tr('归属合计')} {money(data.downstream.amount)}</span>
              </div>
              <ProfitGroupTable
                groups={data.groups}
                total={data.downstream.amount}
                isMobile={isMobile}
                onToggleGroup={toggleGroup}
              />
            </section>
          )}

          {tab === 'users' && (
            <section className="card profit-section">
              <div className="profit-section-header">
                <div>
                  <h3>{tr('用户明细')}</h3>
                  <p>{tr('只统计归属分组内的用户消费，可再按用户筛选。')}</p>
                </div>
                <span className="profit-total-chip">{tr('合计')} {money(data.downstream.amount)}</span>
              </div>
              <ProfitUserTable users={data.users} total={data.downstream.amount} isMobile={isMobile} />
            </section>
          )}

          <footer className="profit-footer">
            <span>
              {tr('下游连接')} {configured ? tr('已配置') : tr('未配置')}
              {scoped ? ` · ${groupIds.length} ${tr('个归属分组')}` : ''}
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
    case 'downstream-db-error': return tr('下游数据库连接失败，相关金额按未知处理。');
    case 'downstream-scope-required': return tr('尚未选择归属分组。下游平台包含其它来源的 key，请先勾选属于你的分组。');
    case 'upstream-not-collected': return tr('部分站点当天还没有上游采集数据，上游金额只包含已采集部分。');
    case 'upstream-in-day': return tr('今日上游仍在增长，毛利为区间估算。');
    case 'upstream-partial-coverage': return tr('部分站点的上游数据在日终前采集，金额可能偏低。');
    case 'upstream-unsupported-platform': return tr('部分站点不支持消费采集，未计入上游金额。');
    case 'profit-archived': return tr('该日已使用本地归档数据（下游平台可能已清理日志），明细仍可查看。');
    default: return tr('没有可统计的站点。');
  }
}
