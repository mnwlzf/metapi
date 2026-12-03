import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useIsMobile } from '../../components/useIsMobile.js';
import { tr } from '../../i18n.js';
import type { ProfitExclusion, ProfitGroupOption, ProfitNotice, ProfitOverview } from '../../../server/shared/profit.js';
import ScopeDrawer, { type ScopeOption } from './ScopeDrawer.js';
import ProfitSummary, { ProfitSiteTable } from './ProfitSummary.js';
import { ProfitUsersByGroup } from './ProfitBreakdown.js';
import ProfitGroupWorkspace from './ProfitGroupWorkspace.js';
import ProfitUsageAnalysis from './ProfitUsageAnalysis.js';
import { mergeProfitGroups } from './profitGroups.js';
import ProfitConnectionSettings from './ProfitConnectionSettings.js';
import {
  dayInZone,
  joinIds,
  joinPairs,
  money,
  parseIds,
  parsePairs,
  shiftDay,
} from './profitModel.js';
import './profit.css';

type View = 'overview' | 'connection';

const LEGACY_TABS: Record<string, string> = {
  today: 'overview', settled: 'overview', groups: 'overview', users: 'overview', connection: 'connection',
};

/**
 * The profit workspace.
 *
 * Two views instead of five tabs: the money question and the connection that feeds
 * it. Everything about a day — margin, upstream sites, group ownership, per-user
 * exclusions — belongs on one screen, so it is one scroll rather than four tabs that
 * hide each other.
 *
 * The claimed groups are not a filter: they define which of the shared platform's
 * groups are ours, so they stay visible as chips and are persisted.
 */
export default function ProfitPanel() {
  const isMobile = useIsMobile();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<ProfitOverview | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [groups, setGroups] = useState<ProfitGroupOption[]>([]);
  const [scopeReady, setScopeReady] = useState(false);
  const [catalogStatus, setCatalogStatus] = useState<'loading' | 'ok' | 'error'>('loading');
  const [scopeSaving, setScopeSaving] = useState(false);
  const [scopeError, setScopeError] = useState('');
  const [scopeReadFailed, setScopeReadFailed] = useState(false);
  const scopeWrites = useRef<Promise<unknown>>(Promise.resolve());
  const scopeWriteVersion = useRef(0);
  const loadVersion = useRef(0);
  const scopeBootstrapped = useRef(false);

  const rawView = params.get('view') ?? params.get('tab') ?? '';
  const view: View = (LEGACY_TABS[rawView] as View) ?? (rawView === 'connection' ? 'connection' : 'overview');
  const day = params.get('day') || '';
  const groupIds = useMemo(() => parseIds(params.get('groupIds')), [params]);
  const exclusions = useMemo(() => parsePairs(params.get('excludePairs')), [params]);

  const merge = useCallback((next: Record<string, string | number[] | ProfitExclusion[] | undefined>) => {
    const merged = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      let text: string;
      if (Array.isArray(value)) {
        text = value.length > 0 && typeof value[0] === 'object'
          ? joinPairs(value as ProfitExclusion[])
          : joinIds(value as number[]);
      } else {
        text = value ?? '';
      }
      if (text) merged.set(key, text);
      else merged.delete(key);
    }
    merged.delete('tab');
    merged.delete('userIds');
    setParams(merged, { replace: true });
  }, [params, setParams]);

  // First visit: adopt the saved scope so the page opens on the right numbers.
  // Each half is adopted only when the URL does not already decide it, so a
  // shared link keeps its own pairs and an edited exclusion list still lands here.
  useEffect(() => {
    if (scopeBootstrapped.current) return;
    scopeBootstrapped.current = true;
    const needGroups = !params.has('groupIds');
    const needPairs = !params.has('excludePairs');
    void (async () => {
      try {
        const scope = await api.getProfitScope();
        const next: { groupIds?: number[]; excludePairs?: ProfitExclusion[] } = {};
        if (needGroups && scope.groupIds.length > 0) next.groupIds = scope.groupIds;
        if (needPairs && scope.exclusions.length > 0) next.excludePairs = scope.exclusions;
        if (next.groupIds || next.excludePairs) merge(next);
      } catch {
        setScopeReadFailed(true);
        setScopeError(tr('读取已保存的归属与排除规则失败，请刷新页面后重试。'));
      } finally {
        setScopeReady(true);
      }
    })();
    // Intentionally once per mount: the saved scope is only a starting point.
  }, []);

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    setError('');
    try {
      const overview = await api.getProfitOverview({
        mode: day ? 'settled' : 'today',
        day: day || undefined,
        groupIds,
        exclusions,
      });
      if (version === loadVersion.current) setData(overview);
    } catch (caught) {
      if (version === loadVersion.current) setError(caught instanceof Error ? caught.message : tr('读取盈亏数据失败'));
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [day, groupIds, exclusions]);

  useEffect(() => {
    if (!scopeReady) return;
    void load();
  }, [scopeReady, load]);

  const loadCatalog = useCallback(async () => {
    setCatalogStatus('loading');
    try {
      const dimensions = await api.getProfitDimensions();
      if (dimensions.status !== 'ok') throw new Error(dimensions.detail || 'catalog-unavailable');
      setGroups(dimensions.groups ?? []);
      setCatalogStatus('ok');
    } catch {
      setCatalogStatus('error');
    }
  }, []);
  useEffect(() => {
    if (view !== 'connection') void loadCatalog();
  }, [view, loadCatalog]);

  const persistScope = useCallback((next: { groupIds: number[]; exclusions: ProfitExclusion[] }) => {
    if (scopeReadFailed) return;
    const version = ++scopeWriteVersion.current;
    setScopeSaving(true);
    setScopeError('');
    // Serialize writes so a slower earlier click cannot overwrite the latest scope.
    scopeWrites.current = scopeWrites.current.catch(() => undefined).then(() => api.saveProfitScope(next))
      .catch((caught) => {
        if (version === scopeWriteVersion.current) setScopeError(`${tr('规则未保存，当前仅为预览。')} ${caught instanceof Error ? caught.message : tr('保存失败')}`);
      }).finally(() => {
        if (version === scopeWriteVersion.current) setScopeSaving(false);
      });
  }, [scopeReadFailed]);

  const setGroupScope = useCallback((next: number[]) => {
    merge({ groupIds: next });
    persistScope({ groupIds: next, exclusions });
  }, [merge, persistScope, exclusions]);

  const setExclusions = useCallback((next: ProfitExclusion[]) => {
    merge({ excludePairs: next });
    persistScope({ groupIds, exclusions: next });
  }, [merge, persistScope, groupIds]);

  /** Exclusions are per pair: the same account can be mine in one group only. */
  const togglePairExclusion = useCallback((groupId: number, userId: number) => {
    const exists = exclusions.some((pair) => pair.groupId === groupId && pair.userId === userId);
    setExclusions(exists
      ? exclusions.filter((pair) => !(pair.groupId === groupId && pair.userId === userId))
      : [...exclusions, { groupId, userId }]);
  }, [exclusions, setExclusions]);

  const workspaceGroups = useMemo(() => mergeProfitGroups(groups, data?.groups ?? [], groupIds,
    data?.filters.excludedGroupIds ?? []), [groups, data, groupIds]);
  const groupOptions: ScopeOption[] = useMemo(() => workspaceGroups.filter((row) => row.groupId > 0).map((row) => ({
    id: row.groupId, label: row.groupName, meta: row.platform ?? undefined,
    amount: data?.downstream.configured && !data.downstream.detail ? row.downstream : null,
  })), [workspaceGroups, data]);

  const labelFor = (id: number) => groupOptions.find((option) => option.id === id)?.label ?? `#${id}`;

  const today = data ? dayInZone(data.timeZone) : '';
  const latestSettledDay = today ? shiftDay(today, -1) : '';
  const configured = data?.downstream.configured ?? false;
  const scoped = groupIds.length > 0;

  const dateControls = (
    <div className="profit-segmented" role="group" aria-label={tr('统计日期')}>
      <button type="button" aria-pressed={!day} onClick={() => merge({ day: '' })}>{tr('今日')}</button>
      <button
        type="button"
        aria-pressed={!!day && day === latestSettledDay}
        disabled={!latestSettledDay}
        onClick={() => merge({ day: latestSettledDay })}
      >
        {tr('昨日')}
      </button>
      <input
        type="date"
        className="profit-date-input"
        aria-label={tr('结算日期')}
        value={day}
        max={latestSettledDay}
        onChange={(event) => merge({ day: event.target.value })}
      />
    </div>
  );

  const toolbar = (
    <div className="profit-toolbar">
      {dateControls}

      <div className="profit-toolbar-field">
        <span className="profit-toolbar-label">{tr('归属分组')}</span>
        <div className="profit-filter-control">
          {groupIds.slice(0, 4).map((id) => (
            <button
              key={id}
              type="button"
              className="profit-chip"
              title={`${tr('移除')}${labelFor(id)}`}
              aria-label={`${tr('移除')}${tr('分组')} ${labelFor(id)}`}
              onClick={() => setGroupScope(groupIds.filter((item) => item !== id))}
            >
              <span>{labelFor(id)}</span>
              <span aria-hidden="true">×</span>
            </button>
          ))}
          {groupIds.length > 4 && (
            <span className="profit-chip-more" aria-label={`${groupIds.length - 4} ${tr('更多')}${tr('分组')}`}>
              +{groupIds.length - 4}
            </span>
          )}
          <ScopeDrawer
            title={tr('选择归属分组')}
            triggerLabel={tr('选择分组')}
            options={groupOptions}
            selected={groupIds}
            onConfirm={setGroupScope}
            emptyText={configured ? tr('该平台暂无分组') : tr('未配置下游数据库，暂无分组')}
            searchPlaceholder={tr('搜索分组')}
            isMobile={isMobile}
            placeholder={configured ? tr('未选择') : tr('未连接')}
          />
        </div>
      </div>

      {exclusions.length > 0 && (
        <div className="profit-toolbar-field">
          <span className="profit-toolbar-label">{tr('用户排除')}</span>
          <div className="profit-filter-control">
            <span className="profit-chip-more">{exclusions.length} {tr('组内用户')}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExclusions([])}>
              {tr('恢复全部')}
            </button>
          </div>
        </div>
      )}

      {(data?.filters.excludedGroupIds?.length ?? 0) > 0 && (
        <Link className="profit-chip" to="/profit/exclusions">
          {tr('整组排除')} {data!.filters.excludedGroupIds.length} {tr('个分组')}
        </Link>
      )}

      {(scoped || exclusions.length > 0) && (
        <button
          type="button"
          className="btn btn-ghost profit-toolbar-reset"
          onClick={() => { merge({ groupIds: [], excludePairs: [] }); persistScope({ groupIds: [], exclusions: [] }); }}
        >
          {tr('清除归属与用户筛选')}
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
            {tr('上游为实际消耗，下游为归属分组内按排除规则计入的消费，差额为用量毛利。')}
            {data ? <span> · USD · {data.timeZone}</span> : null}
          </p>
        </div>
        <div className="profit-header-actions">
          <div className="profit-views" role="tablist" aria-label={tr('盈亏分析功能区')}>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'overview'}
              onClick={() => merge({ view: 'overview' })}
            >
              {tr('盈亏')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'connection'}
              onClick={() => merge({ view: 'connection' })}
            >
              {tr('数据连接')}
            </button>
          </div>
          <Link className="btn btn-ghost" to="/profit/exclusions">{tr('排除配置')}</Link>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={loading}
            onClick={() => void load()}
          >
            {loading ? tr('读取中…') : tr('刷新')}
          </button>
        </div>
      </header>

      {view === 'overview' && toolbar}

      {error && (
        <div role="alert" className="profit-notice is-error">
          {error}
          <button type="button" className="btn btn-ghost" onClick={() => void load()}>{tr('重试')}</button>
        </div>
      )}
      {scopeError && <div role="alert" className="profit-notice is-error">{scopeError}
        {!scopeReadFailed && <button type="button" className="btn btn-ghost" disabled={scopeSaving}
          onClick={() => persistScope({ groupIds, exclusions })}>{tr('重新保存规则')}</button>}
      </div>}

      {data && <Notices notices={data.notices} />}

      {!data && !error && <div className="card profit-empty">{tr('正在读取盈亏数据…')}</div>}

      {data && view === 'connection' && <ProfitConnectionSettings onChanged={() => void load()} />}

      {data && view === 'overview' && (
        <>
          <ProfitSummary data={data} />

          <ProfitGroupWorkspace groups={workspaceGroups} selected={groupIds} total={data.downstream.amount}
            isMobile={isMobile} saving={scopeSaving || scopeReadFailed} usageAvailable={data.downstream.configured && data.downstream.status !== 'error' && !data.downstream.detail}
            activity={data.analytics?.groups}
            catalogStatus={catalogStatus} onRetryCatalog={() => void loadCatalog()} onChange={setGroupScope} />

          <ProfitUsageAnalysis data={data} isMobile={isMobile} />

          <section className="card profit-section">
            <div className="profit-section-header">
              <div>
                <h3>{tr('下游用户')}</h3>
                <p>{tr('归属分组内默认全部计入；取消勾选可排除该用户在本组的收入。整组排除的分组需在排除配置中恢复。')}</p>
              </div>
              <span className="profit-total-chip">
                {tr('合计')} {money(data.downstream.amount)}
                {data.downstream.excludedByUser > 0 && ` · ${tr('已排除指定用户')} ${money(data.downstream.excludedByUser)}`}
              </span>
            </div>
            <ProfitUsersByGroup
              users={data.users}
              total={data.downstream.amount}
              isMobile={isMobile}
              onToggleUser={togglePairExclusion}
            />
          </section>

          <details className="card profit-section profit-section-collapsible">
            <summary>
              <h3>{tr('上游站点明细')}</h3>
              <span className="profit-muted">
                {data.upstream.sites.length} {tr('个站点')} · {money(data.upstream.amount)}
              </span>
            </summary>
            <ProfitSiteTable data={data} />
          </details>

          <footer className="profit-footer">
            <span>
              {tr('下游连接')} {configured ? tr('已配置') : tr('未配置')}
              {scoped ? ` · ${groupIds.length} ${tr('个归属分组')}` : ` · ${tr('未选择归属分组')}`}
            </span>
            <span>{tr('按下游消费核算，非现金实收；充值与赠送余额的消费尚未拆分。')}</span>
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
