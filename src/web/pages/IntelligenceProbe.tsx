import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api.js';
import type { IntelligenceSettings, IntelligenceKeyPolicy, IntelligenceTarget } from '../../server/contracts/intelligenceProbe.js';
import { tr } from '../i18n.js';
import { useToast } from '../components/Toast.js';
import { useIsMobile } from '../components/useIsMobile.js';
import { MobileCard, MobileField } from '../components/MobileCard.js';
import ResponsiveFilterPanel from '../components/ResponsiveFilterPanel.js';
import PaginationControls from '../components/PaginationControls.js';
import { formatDateTimeLocal } from './helpers/checkinLogTime.js';
import SettingsPanel from './intelligence-probe/SettingsPanel.js';
import KeyControls from './intelligence-probe/KeyControls.js';
import ResultPreview from './intelligence-probe/ResultPreview.js';
import {
  AlertIcon,
  ClockIcon,
  EmptyState,
  EyeIcon,
  FilterIcon,
  KeyStateChip,
  QUALITY_CODES,
  QualityChip,
  SearchIcon,
  ShieldIcon,
  compactDateTime,
  keyStateOf,
  qualityLabel,
  rateLabel,
  relativeTime,
  shortDate,
  splitClock,
} from './intelligence-probe/presentation.js';
import '../styles/intelligence-probe.css';

type Tab = 'keys' | 'logs' | 'settings';

export default function IntelligenceProbe() {
  const toast = useToast();
  const isMobile = useIsMobile();
  const [tab, setTab] = useState<Tab>('keys');
  const [siteId, setSiteId] = useState('');
  const [search, setSearch] = useState('');
  const [keyState, setKeyState] = useState('');
  const [logStatus, setLogStatus] = useState('');
  const [logKeyId, setLogKeyId] = useState('');
  const [page, setPage] = useState(1);
  const [logPage, setLogPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [filterOpen, setFilterOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Built per render, not at module scope: tr() resolves against the live language.
  const tabs: ReadonlyArray<readonly [Tab, string]> = [
    ['keys', tr('Key 管理')],
    ['logs', tr('检测记录')],
    ['settings', tr('检测配置')],
  ];
  const keyStateOptions: ReadonlyArray<readonly [string, string]> = [
    ['', tr('全部状态')],
    ['eligible', tr('允许检测')],
    ['blocked', tr('降智禁用')],
    ['manual', tr('手动禁用／不可用')],
    ['running', tr('检测中／排队中')],
  ];
  const logStatusOptions: ReadonlyArray<readonly [string, string]> = [
    ['', tr('全部结论')],
    ...QUALITY_CODES.map((code) => [code as string, qualityLabel(code)] as const),
  ];

  const overview = useQuery({ queryKey: ['intelligence-probe'], queryFn: api.getIntelligenceOverview, refetchInterval: 10000 });
  const logs = useQuery({ queryKey: ['intelligence-logs', logPage, pageSize, siteId, logStatus, logKeyId],
    queryFn: () => api.getIntelligenceLogs({ page: logPage, pageSize, siteId: siteId ? Number(siteId) : undefined, status: logStatus || undefined, keyId: logKeyId || undefined }),
    enabled: tab === 'logs', refetchInterval: tab === 'logs' ? 10000 : false });

  const data = overview.data;
  const targets = data?.targets ?? [];
  const filtered = useMemo(() => targets.filter((target) => (!siteId || target.siteId === Number(siteId))
    && (!search || `${target.siteName} ${target.keyName} ${target.keyMasked} ${target.model} ${target.group || ''}`.toLowerCase().includes(search.toLowerCase()))
    && (!keyState || (keyState === 'blocked' ? target.blocked : keyState === 'manual' ? target.manualDisabled : keyState === 'eligible' ? target.eligible : target.running || target.queued))), [targets, siteId, search, keyState]);
  const safePage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  const visible = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  const counts = useMemo(() => ({
    total: targets.length,
    eligible: targets.filter((target) => target.eligible).length,
    blocked: targets.filter((target) => target.blocked).length,
    active: targets.filter((target) => target.running || target.queued).length,
  }), [targets]);
  const runnable = targets.filter((target) => target.eligible && !target.running && !target.queued
    && (!siteId || target.siteId === Number(siteId)));

  const enforcing = !!data?.settings.disableOnFailure;
  const keysFilterCount = (siteId ? 1 : 0) + (keyState ? 1 : 0);
  const logsFilterCount = (siteId ? 1 : 0) + (logStatus ? 1 : 0) + (logKeyId ? 1 : 0);
  const lastSynced = overview.dataUpdatedAt
    ? new Date(overview.dataUpdatedAt).toLocaleTimeString('zh-CN', { hour12: false })
    : null;

  async function action(work: () => Promise<unknown>, message?: string) {
    setBusy(true);
    try { await work(); if (message) toast.success(message); await overview.refetch(); if (tab === 'logs') await logs.refetch(); return true; }
    catch (error) { toast.error(error instanceof Error ? error.message : tr('操作失败')); return false; }
    finally { setBusy(false); }
  }
  async function saveSettings(settings: IntelligenceSettings) {
    if (await action(() => api.saveIntelligenceSettings(settings), tr('检测配置已保存'))) setSettingsRevision((old) => old + 1);
  }
  async function saveKey(id: string, policy: IntelligenceKeyPolicy) {
    await action(() => api.saveIntelligenceKey(id, policy), tr('Key 检测配置已保存'));
  }
  function run(ids?: string[]) {
    void action(async () => {
      const result = await api.runIntelligenceTests(ids);
      toast.success(`${tr('已加入')} ${result.queued} ${tr('个 Key，跳过')} ${result.skipped} ${tr('个')}`);
    });
  }
  function showLogs(id: string) { setLogKeyId(id); setLogPage(1); setTab('logs'); }

  function selectTab(next: Tab) {
    setTab(next);
    setFilterOpen(false);
  }
  function onTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    const forwards = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    const backwards = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    if (!forwards && !backwards) return;
    event.preventDefault();
    const nextIndex = (index + (forwards ? 1 : -1) + tabs.length) % tabs.length;
    selectTab(tabs[nextIndex][0]);
    tabRefs.current[nextIndex]?.focus();
  }

  function renderFilters(kind: 'keys' | 'logs') {
    return <>
      <label className="iq-field">
        <span>{tr('站点')}</span>
        <select className="iq-input" aria-label={tr('筛选站点')} value={siteId} onChange={(event) => { setSiteId(event.target.value); setPage(1); setLogPage(1); }}>
          <option value="">{tr('全部站点')}</option>
          {data?.sites.map((site) => <option value={site.id} key={site.id}>{site.name}</option>)}
        </select>
      </label>
      {kind === 'keys' ? <label className="iq-field">
        <span>{tr('状态')}</span>
        <select className="iq-input" aria-label={tr('筛选 Key 状态')} value={keyState} onChange={(event) => { setKeyState(event.target.value); setPage(1); }}>
          {keyStateOptions.map(([value, label]) => <option value={value} key={value || 'all'}>{label}</option>)}
        </select>
      </label> : <label className="iq-field">
        <span>{tr('检测结论')}</span>
        <select className="iq-input" aria-label={tr('筛选检测结论')} value={logStatus} onChange={(event) => { setLogStatus(event.target.value); setLogPage(1); }}>
          {logStatusOptions.map(([value, label]) => <option value={value} key={value || 'all'}>{label}</option>)}
        </select>
      </label>}
    </>;
  }

  function renderToolbar(kind: 'keys' | 'logs') {
    const filterCount = kind === 'keys' ? keysFilterCount : logsFilterCount;
    const filters = renderFilters(kind);
    const activeKey = kind === 'logs' && logKeyId
      ? targets.find((target) => target.id === logKeyId)?.keyName || logKeyId
      : null;
    return <div className="iq-toolbar">
      {kind === 'keys' && <div className="iq-search">
        <span className="iq-search-icon"><SearchIcon /></span>
        <input className="iq-search-input" aria-label={tr('搜索 Key')} placeholder={tr('搜索 Key、模型或分组')} value={search}
          onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
        {search && <button type="button" className="iq-search-clear" aria-label={tr('清除搜索')} onClick={() => { setSearch(''); setPage(1); }}>✕</button>}
      </div>}
      <ResponsiveFilterPanel
        isMobile={isMobile}
        mobileOpen={filterOpen}
        onMobileOpen={() => setFilterOpen(true)}
        onMobileClose={() => setFilterOpen(false)}
        mobileTitle={kind === 'keys' ? tr('筛选检测对象') : tr('筛选检测记录')}
        mobileContent={<div className="iq-filter-stack">{filters}</div>}
        desktopContent={<div className="iq-filter-row">{filters}</div>}
        mobileTrigger={<button type="button" className={`btn btn-ghost btn-outline iq-filter-trigger${filterCount ? ' is-active' : ''}`} onClick={() => setFilterOpen(true)}>
          <FilterIcon />{tr('筛选')}{filterCount ? <span className="iq-filter-count">{filterCount}</span> : null}
        </button>}
        mobileTriggerWrapperClassName="iq-filter-trigger-wrap"
      />
      {(activeKey || filterCount > 0 || (kind === 'keys' && search)) && <div className="iq-toolbar-end">
        {activeKey && <span className="iq-filter-chip">{tr('Key：')}{activeKey}
          <button type="button" aria-label={tr('清除 Key 筛选')} onClick={() => { setLogKeyId(''); setLogPage(1); }}>✕</button>
        </span>}
        <button type="button" className="btn btn-link iq-clear" onClick={() => {
          if (kind === 'keys') { setSearch(''); setKeyState(''); }
          else { setLogStatus(''); setLogKeyId(''); }
          setSiteId('');
          setPage(1); setLogPage(1);
        }}>{tr('清除筛选')}</button>
      </div>}
    </div>;
  }

  function renderKeyRow(target: IntelligenceTarget) {
    const state = keyStateOf(target);
    const lastSeen = relativeTime(target.lastRunAt);
    return <article className={`iq-key is-${state.tone}`} key={target.id}>
      <div className="iq-key-identity">
        <span className={`iq-key-avatar is-${state.tone}`} aria-hidden="true">{target.keyName.slice(0, 1).toUpperCase()}</span>
        <div className="iq-key-id">
          <div className="iq-key-name-row">
            <span className="iq-key-name">{target.keyName}</span>
            <span className={`iq-key-rate${target.rate === null ? ' is-unknown' : ''}`}>{rateLabel(target.rate)}</span>
          </div>
          <div className="iq-key-sub">
            <span className="iq-key-site" title={target.siteName}>{target.siteName}</span>
            <code className="iq-key-mask">{target.keyMasked}</code>
            {target.group && target.group !== 'default' && <span className="iq-key-group">{target.group}</span>}
          </div>
        </div>
      </div>
      <div className="iq-key-verdict">
        <div className="iq-key-chips">
          <KeyStateChip target={target} />
          <QualityChip quality={target.lastQuality} />
        </div>
        <p className="iq-key-reason" title={target.lastReason || ''}>{target.lastReason || tr('还没有检测结论')}</p>
        <div className="iq-key-facts">
          <span><ClockIcon />{tr('间隔')} {target.intervalHours} {tr('小时')}</span>
          <span>{tr('上次')} {lastSeen || (target.lastRunAt ? compactDateTime(target.lastRunAt) : tr('从未检测'))}</span>
          <span>{tr('下次')} {compactDateTime(target.nextRunAt) || '—'}</span>
        </div>
        {!target.eligible && <p className="iq-key-blocker"><AlertIcon />{target.reason}</p>}
      </div>
      <KeyControls key={`${target.id}:${target.policy.mode}:${target.policy.model}`} target={target} busy={busy}
        onSave={saveKey} onRun={(id) => run([id])} onLogs={showLogs} />
    </article>;
  }

  const keysPanel = <section className="iq-panel" aria-labelledby="iq-keys-heading">
    <header className="iq-panel-head">
      <div>
        <h3 id="iq-keys-heading">{tr('检测对象')}</h3>
        <p>{tr('只有“允许检测”的 Key 会参与；手动禁用的 Key 始终跳过。')}</p>
      </div>
      <span className="iq-panel-count">{tr('{n} 个 Key').replace('{n}', String(filtered.length))}</span>
    </header>
    {overview.isLoading
      ? <div className="iq-key-list">{Array.from({ length: 3 }).map((_, index) => <div className="iq-key iq-key--skeleton" key={index} aria-hidden="true">
        <span className="skeleton iq-skeleton-avatar" /><span className="skeleton iq-skeleton-line" /><span className="skeleton iq-skeleton-block" />
      </div>)}</div>
      : !visible.length
        ? <EmptyState
          title={targets.length ? tr('没有符合筛选条件的 Key') : tr('还没有可检测的上游 Key')}
          description={targets.length ? tr('换个站点或清空筛选条件再试一次。') : tr('先在站点里导入账号或令牌，降智检测会自动列出它们。')}
          action={targets.length
            ? <button type="button" className="btn btn-ghost btn-outline" onClick={() => { setSearch(''); setKeyState(''); setSiteId(''); setPage(1); }}>{tr('清空筛选')}</button>
            : <button type="button" className="btn btn-primary" onClick={() => selectTab('settings')}>{tr('去配置检测')}</button>} />
        : isMobile
          ? <div className="mobile-card-list">{visible.map((target) => <MobileCard key={target.id} title={target.keyName}
            subtitle={`${target.siteName} · ${target.keyMasked}`} headerActions={<KeyStateChip target={target} />}>
            <MobileField label={tr('最近结论')} stacked value={<div className="iq-mobile-verdict">
              <QualityChip quality={target.lastQuality} />
              <p>{target.lastReason || tr('还没有检测结论')}</p>
            </div>} />
            <MobileField label={tr('分组倍率')} value={`${target.group || tr('默认分组')} · ${rateLabel(target.rate)}`} />
            <MobileField label={tr('检测状态')} value={target.reason} stacked />
            <MobileField label={tr('最近检测')} value={formatDateTimeLocal(target.lastRunAt)} />
            <KeyControls key={`${target.id}:${target.policy.mode}:${target.policy.model}`} target={target} busy={busy}
              onSave={saveKey} onRun={(id) => run([id])} onLogs={showLogs} />
          </MobileCard>)}</div>
          : <div className="iq-key-list" aria-busy={busy}>{visible.map(renderKeyRow)}</div>}
    <PaginationControls page={safePage} totalPages={Math.max(1, Math.ceil(filtered.length / pageSize))} onPageChange={setPage}
      visible={filtered.length > 0}
      pageSize={pageSize} onPageSizeChange={(size) => { setPageSize(size); setPage(1); setLogPage(1); }} totalItems={filtered.length} />
  </section>;

  const logsPanel = <section className="iq-panel" aria-labelledby="iq-logs-heading">
    <header className="iq-panel-head">
      <div>
        <h3 id="iq-logs-heading">{tr('检测记录')}</h3>
        <p>{tr('每轮尝试单独成条，完整结果与作品最多保留 7 天。')}</p>
      </div>
      <span className="iq-panel-count">{tr('共 {n} 条').replace('{n}', String(logs.data?.total ?? 0))}</span>
    </header>
    {logs.error && <div className="iq-alert is-danger" role="alert"><AlertIcon />{logs.error instanceof Error ? logs.error.message : tr('读取记录失败')}
      <button type="button" className="btn btn-link" onClick={() => void logs.refetch()}>{tr('重试')}</button></div>}
    {logs.isLoading
      ? <div className="iq-log-list">{Array.from({ length: 2 }).map((_, index) => <div className="iq-log iq-log--skeleton" key={index} aria-hidden="true">
        <span className="skeleton iq-skeleton-time" /><span className="skeleton iq-skeleton-line" />
      </div>)}</div>
      : !logs.data?.items.length
        ? <EmptyState title={tr('还没有检测记录')} description={tr('配置默认模型后，点“立即检测”或等待定时任务，结果会出现在这里。')}
          action={<button type="button" className="btn btn-primary" onClick={() => selectTab('settings')}>{tr('去配置检测')}</button>} />
        : isMobile
          ? <div className="mobile-card-list">{logs.data.items.map((log) => <MobileCard key={log.id} title={`${log.siteName} / ${log.keyName}`}
            subtitle={formatDateTimeLocal(log.startedAt)} headerActions={<QualityChip quality={log.status} />}
            footerActions={<button className="btn btn-ghost btn-outline" onClick={() => setPreviewId(log.id)}>{log.hasHtml ? tr('预览作品') : tr('查看详情')}</button>}>
            <MobileField label={tr('模型')} value={log.model} />
            <MobileField label={tr('倍率')} value={rateLabel(log.rate)} />
            <MobileField label={tr('本轮尝试')} value={tr('第 {n} 次').replace('{n}', String(log.attempt))} />
            <MobileField label={tr('原因')} value={log.reason || tr('正在检测…')} stacked />
          </MobileCard>)}</div>
          : <ol className="iq-log-list">{logs.data.items.map((log) => {
            const clock = splitClock(log.startedAt);
            return <li className="iq-log" key={log.id}>
              <div className="iq-log-time">
                <strong>{clock.date}</strong>
                <span>{clock.time}</span>
              </div>
              <div className="iq-log-main">
                <div className="iq-log-title">
                  <span className="iq-log-site">{log.siteName}</span>
                  <span className="iq-log-key">{log.keyName}</span>
                  <span className="iq-log-attempt">{tr('第 {n} 次').replace('{n}', String(log.attempt))}</span>
                </div>
                <p className="iq-log-reason" title={log.reason || ''}>{log.reason || tr('正在检测…')}</p>
                <div className="iq-log-meta">
                  <span className="iq-log-model">{log.model}</span>
                  <span>{rateLabel(log.rate)}</span>
                  <span>{tr('到期')} {shortDate(log.expiresAt) || formatDateTimeLocal(log.expiresAt)}</span>
                </div>
              </div>
              <div className="iq-log-side">
                <QualityChip quality={log.status} />
                <button type="button" className="btn btn-ghost btn-outline" onClick={() => setPreviewId(log.id)}>{log.hasHtml ? tr('预览作品') : tr('查看详情')}</button>
              </div>
            </li>;
          })}</ol>}
    <PaginationControls page={logPage} totalPages={Math.max(1, Math.ceil((logs.data?.total ?? 0) / pageSize))} onPageChange={setLogPage}
      visible={(logs.data?.total ?? 0) > 0}
      pageSize={pageSize} onPageSizeChange={(size) => { setPageSize(size); setLogPage(1); setPage(1); }} totalItems={logs.data?.total ?? 0} />
  </section>;

  return <div className="animate-fade-in iq-page">
    <header className="iq-header">
      <div className="iq-header-text">
        <p className="iq-eyebrow">INTELLIGENCE PROBE</p>
        <h2 className="iq-title">{tr('降智检测')}</h2>
        <p className="iq-subtitle">
          {tr('按上游 Key 探测模型是否降智，结论保留 7 天')}
          <span className="iq-subtitle-sep" aria-hidden="true">·</span>
          <span className="iq-live"><i className={counts.active ? 'is-busy' : ''} aria-hidden="true" />{lastSynced ? `${tr('更新于')} ${lastSynced}` : tr('正在读取…')}</span>
        </p>
      </div>
      <div className="iq-header-actions">
        <button className="btn btn-ghost btn-outline" disabled={busy} onClick={() => void action(api.cancelIntelligenceTests, tr('已取消队列与进行中的检测'))}>{tr('停止检测')}</button>
        <button className="btn btn-primary" disabled={busy || !runnable.length} onClick={() => run(runnable.map((target) => target.id))}
          title={runnable.length ? undefined : tr('当前没有可检测的 Key：先在检测配置里指定默认模型，并把 Key 的参与方式设为允许检测')}>
          {siteId ? tr('检测当前站点的 Key') : tr('检测全部符合条件的 Key')}
        </button>
      </div>
    </header>

    {overview.error && <div className="iq-alert is-danger" role="alert"><AlertIcon />{overview.error instanceof Error ? overview.error.message : tr('加载失败')}
      <button type="button" className="btn btn-link" onClick={() => void overview.refetch()}>{tr('重试')}</button></div>}

    <section className={`iq-overview${enforcing ? ' is-enforcing' : ''}`} aria-label={tr('检测运行状态')}>
      <div className="iq-mode">
        <span className="iq-mode-icon" aria-hidden="true">{enforcing ? <ShieldIcon /> : <EyeIcon />}</span>
        <div className="iq-mode-text">
          <div className="iq-mode-title">
            {enforcing ? tr('自动禁用已开启') : tr('观察模式')}
            <span className="iq-mode-tag">{enforcing ? tr('检测不通过会禁用 Key') : tr('只记录，不禁用')}</span>
          </div>
          <p className="iq-mode-desc">
            {enforcing
              ? tr('本轮所有尝试都明确降智时禁用整个 Key；后续检测正常后自动解除。手动禁用始终优先。')
              : tr('仅记录新检测结果，不新增降智禁用。手动禁用始终优先。')}
          </p>
        </div>
      </div>
      <dl className="iq-metrics">
        <div className="iq-metric">
          <dt>{tr('上游 Key')}</dt>
          <dd>{counts.total}</dd>
        </div>
        <div className="iq-metric">
          <dt>{tr('允许检测')}</dt>
          <dd>{counts.eligible}</dd>
        </div>
        <div className={`iq-metric${counts.blocked ? ' is-danger' : ''}`}>
          <dt>{tr('降智禁用')}</dt>
          <dd>{counts.blocked}</dd>
        </div>
        <div className={`iq-metric${counts.active ? ' is-active' : ''}`}>
          <dt>{tr('检测中／排队')}</dt>
          <dd>{counts.active}</dd>
        </div>
      </dl>
    </section>

    <div className="iq-tabs" role="tablist" aria-label={tr('降智检测功能')}>
      {tabs.map(([value, label], index) => <button key={value} ref={(node) => { tabRefs.current[index] = node; }} role="tab"
        id={`iq-tab-${value}`} aria-selected={tab === value} aria-controls={`iq-tabpanel-${value}`} tabIndex={tab === value ? 0 : -1}
        className={tab === value ? 'active' : ''} onClick={() => selectTab(value)}
        onKeyDown={(event) => onTabKeyDown(event, index)}>{label}</button>)}
    </div>

    <div id={`iq-tabpanel-${tab}`} role="tabpanel" aria-labelledby={`iq-tab-${tab}`} className="iq-tabpanel">
      {tab === 'settings'
        ? data && <SettingsPanel key={settingsRevision} initial={data.settings} sites={data.sites} saving={busy} onSave={saveSettings} />
        : <>
          {renderToolbar(tab)}
          {tab === 'keys' ? keysPanel : logsPanel}
        </>}
    </div>

    {previewId && <ResultPreview id={previewId} onClose={() => setPreviewId(null)} />}
  </div>;
}
