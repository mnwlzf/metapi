import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useIsMobile } from '../../components/useIsMobile.js';
import { tr } from '../../i18n.js';
import type { ProfitExclusion, ProfitGroupOption, ProfitNotice, ProfitOverview } from '../../../server/shared/profit.js';
import ProfitSummary, { ProfitSiteTable } from './ProfitSummary.js';
import { ProfitUsersByGroup } from './ProfitBreakdown.js';
import ProfitGroupWorkspace from './ProfitGroupWorkspace.js';
import ProfitUsageAnalysis from './ProfitUsageAnalysis.js';
import { mergeProfitGroups } from './profitGroups.js';
import ProfitConnectionSettings from './ProfitConnectionSettings.js';
import ProfitArchiveActions from './ProfitArchiveActions.js';
import ProfitArchiveHistory from './ProfitArchiveHistory.js';
import ProfitReportBreakdown from './ProfitReportBreakdown.js';
import './reportWorkspace.css';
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

type View = 'overview' | 'analysis' | 'settings' | 'archives' | 'connection';
const VIEWS: Array<[View, () => string, () => string]> = [
  ['overview', () => tr('盈亏日报'), () => tr('核对每日收支')], ['analysis', () => tr('用量分析'), () => tr('模型、分组与用户')],
  ['settings', () => tr('核算设置'), () => tr('归属与排除规则')], ['archives', () => tr('历史归档'), () => tr('长期查询与回溯')],
  ['connection', () => tr('数据连接'), () => tr('下游数据库')],
];
const LEGACY_TABS: Record<string, View> = { today: 'overview', settled: 'overview', groups: 'settings', users: 'settings' };

/** Separate report review from standing accounting changes and connection setup. */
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
  const view: View = LEGACY_TABS[rawView] ?? (VIEWS.some(([id]) => id === rawView) ? rawView as View : 'overview');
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
    if (!scopeReady || view === 'archives' || view === 'connection') return;
    void load();
  }, [scopeReady, load, view]);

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
    if (view === 'settings') void loadCatalog();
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
    if (scopeReadFailed) return;
    const exists = exclusions.some((pair) => pair.groupId === groupId && pair.userId === userId);
    setExclusions(exists
      ? exclusions.filter((pair) => !(pair.groupId === groupId && pair.userId === userId))
      : [...exclusions, { groupId, userId }]);
  }, [exclusions, setExclusions, scopeReadFailed]);

  const workspaceGroups = useMemo(() => mergeProfitGroups(groups, data?.groups ?? [], groupIds,
    data?.filters.excludedGroupIds ?? []), [groups, data, groupIds]);
  const today = data ? dayInZone(data.timeZone) : '';
  const latestSettledDay = today ? shiftDay(today, -1) : '';
  const configured = data?.downstream.configured ?? false;
  const reportVisible = view === 'overview' || view === 'analysis';
  const frozen = !!data?.archive;
  const reportCurrent = !!data && (day ? data.day === day : data.mode === 'today');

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
          {reportVisible && <button type="button" className="btn btn-ghost" disabled={loading}
            onClick={() => void load()}>{loading ? tr('读取中…') : tr('刷新日报')}</button>}
        </div>
      </header>

      <nav className="pr-navigation" role="tablist" aria-label={tr('盈亏分析功能区')}>
        {VIEWS.map(([id, title, hint]) => <button key={id} role="tab" aria-selected={view === id}
          onClick={() => merge({ view: id })}><strong>{title()}</strong><small>{hint()}</small></button>)}
      </nav>
      {reportVisible && <div className="pr-report-toolbar">
        {dateControls}<div className="pr-report-status"><span className={`profit-badge ${frozen ? 'is-success' : 'is-muted'}`}>
          {loading ? tr('读取中…') : frozen ? tr('已归档') : day ? tr('待确认归档') : tr('今日动态数据')}</span>
          <small>{data?.timeZone} · USD</small></div>
      </div>}
      {view === 'archives' && <ProfitArchiveHistory isMobile={isMobile} onOpen={(archiveDay) => merge({ view: 'overview', day: archiveDay })} />}
      {view === 'connection' && <ProfitConnectionSettings onChanged={() => void load()} />}

      {(reportVisible || view === 'settings') && error && (
        <div role="alert" className="profit-notice is-error">
          {error}
          <button type="button" className="btn btn-ghost" onClick={() => void load()}>{tr('重试')}</button>
        </div>
      )}
      {view === 'settings' && scopeError && <div role="alert" className="profit-notice is-error">{scopeError}
        {!scopeReadFailed && <button type="button" className="btn btn-ghost" disabled={scopeSaving}
          onClick={() => persistScope({ groupIds, exclusions })}>{tr('重新保存规则')}</button>}
      </div>}

      {reportVisible && data && !loading && reportCurrent && <Notices
        notices={data.archive ? data.notices.filter((notice) => notice.code !== 'profit-archived') : data.notices} />}
      {reportVisible && loading && <div role="status" className="card profit-empty">{tr('正在读取日报…')}</div>}
      {data && reportVisible && !loading && !error && reportCurrent && <>
        <ProfitArchiveActions key={`${data.day}:${data.archive?.archivedAt ?? 'draft'}`} data={data}
          disabled={scopeSaving || !!scopeError} onArchived={setData} />
        {view === 'overview' ? <>
          <ProfitSummary data={data} />
          <ProfitReportBreakdown data={data} isMobile={isMobile} />
          <section className="card profit-section"><header className="profit-section-header"><div>
            <h3>{tr('上游成本明细')}</h3><p>{tr('上游成本覆盖本站全部消耗，独立于下游排除规则。')}</p>
          </div><span className="profit-total-chip">{money(data.upstream.amount)}</span></header><ProfitSiteTable data={data} /></section>
          <details className="card pr-rules"><summary>{tr('本日报表的核算规则')}
            <span>{data.filters.groupIds.length} {tr('个归属分组')} · {frozen ? tr('归档时固定') : tr('当前规则')}</span></summary>
            <div><p>{tr('归属分组 ID')}：{data.filters.groupIds.join('、') || '—'}</p>
              <p>{tr('整组排除 ID')}：{data.filters.excludedGroupIds.join('、') || '—'}</p>
              <p>{tr('组内用户排除（分组 : 用户）')}：{data.filters.exclusions.map((pair) => `${pair.groupId}:${pair.userId}`).join('、') || '—'}</p>
              {!frozen && <button className="btn btn-ghost" onClick={() => merge({ view: 'settings' })}>{tr('管理核算规则')}</button>}</div>
          </details>
        </> : <ProfitUsageAnalysis data={data} isMobile={isMobile} />}
        <footer className="profit-footer"><span>{data.day} · {data.timeZone}</span>
          <span>{tr('按下游消费核算，非现金实收；充值与赠送余额的消费尚未拆分。')}</span></footer>
      </>}
      {view === 'settings' && <>
        <section className="card pr-settings-intro"><div><h3>{tr('核算规则')}</h3>
          <p>{tr('管理属于你的下游分组、免费内部分组和指定用户。修改仅影响未归档日报，已归档日期保持原样。')}</p></div>
          <Link className="btn btn-primary" to="/profit/exclusions">{tr('整组与用户排除配置')}</Link></section>
        {frozen ? <div className="profit-notice is-info">{tr('当前选择的是已归档日期。核算设置请使用今日用量作为参考。')}
          <button className="btn btn-ghost" onClick={() => merge({ day: '' })}>{tr('切换今日以管理规则')}</button></div>
          : data && <>
            <div className="pr-report-toolbar">{dateControls}<span className="profit-muted">{data.day} · {tr('规则适用于所有未归档日期')}</span></div>
            <ProfitGroupWorkspace groups={workspaceGroups} selected={groupIds} total={data.downstream.amount}
              isMobile={isMobile} saving={scopeSaving || scopeReadFailed || loading || !!error} usageAvailable={configured && data.downstream.status !== 'error' && !data.downstream.detail}
              activity={data.analytics?.groups} catalogStatus={catalogStatus} onRetryCatalog={() => void loadCatalog()} onChange={setGroupScope} />
            <section className="card profit-section"><header className="profit-section-header"><div><h3>{tr('组内用户计入规则')}</h3>
              <p>{tr('取消勾选，仅排除该用户在本组的消费；整组排除请通过排除配置管理。此处以当前所选日期的用户为参考。')}</p></div>
              <span className="profit-total-chip">{scopeSaving ? tr('保存中…') : tr('修改自动保存')}</span></header>
              <ProfitUsersByGroup users={data.users} total={data.downstream.amount} isMobile={isMobile}
                readOnly={scopeReadFailed || loading || !!error} onToggleUser={togglePairExclusion} /></section>
          </>}
      </>}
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
    case 'profit-archived': return tr('原始用量来自本地历史记录；手动归档前仍按当前核算规则计算。');
    default: return tr('没有可统计的站点。');
  }
}
