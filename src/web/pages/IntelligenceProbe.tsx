import { useState } from 'react';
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
import '../styles/intelligence-probe.css';

type Tab = 'keys' | 'settings' | 'logs';
// Thunks, not values: a module-level `tr()` would freeze the language at import.
const QUALITY: Record<string, () => string> = {
  normal: () => tr('正常'),
  degraded: () => tr('疑似降智'),
  unknown: () => tr('无法判定'),
  error: () => tr('检测异常'),
  running: () => tr('检测中'),
};
function qualityLabel(quality: string): string {
  return QUALITY[quality]?.() ?? quality;
}
function qualityBadge(quality: string | null) {
  return <span className={`badge ${quality === 'normal' ? 'badge-success' : quality === 'degraded' ? 'badge-error' : 'badge-warning'}`}>{quality ? qualityLabel(quality) : tr('尚未检测')}</span>;
}
function keyStatus(target: IntelligenceTarget) {
  return target.manualDisabled ? <span className="badge">{tr('手动禁用／不可用')}</span> : target.blocked
    ? <span className="badge badge-error">{tr('降智禁用')}</span> : <span className="badge badge-success">{tr('未被降智禁用')}</span>;
}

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
  const overview = useQuery({ queryKey: ['intelligence-probe'], queryFn: api.getIntelligenceOverview, refetchInterval: 10000 });
  const logs = useQuery({ queryKey: ['intelligence-logs', logPage, pageSize, siteId, logStatus, logKeyId],
    queryFn: () => api.getIntelligenceLogs({ page: logPage, pageSize, siteId: siteId ? Number(siteId) : undefined, status: logStatus || undefined, keyId: logKeyId || undefined }),
    enabled: tab === 'logs', refetchInterval: tab === 'logs' ? 10000 : false });
  const data = overview.data;
  const targets = data?.targets ?? [];
  const filtered = targets.filter((target) => (!siteId || target.siteId === Number(siteId))
    && (!search || `${target.siteName} ${target.keyName} ${target.keyMasked} ${target.model} ${target.group || ''}`.toLowerCase().includes(search.toLowerCase()))
    && (!keyState || (keyState === 'blocked' ? target.blocked : keyState === 'manual' ? target.manualDisabled : keyState === 'eligible' ? target.eligible : target.running || target.queued)));
  const safePage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  const visible = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);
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
  const siteFilter = <label>{tr('站点')}<select className="input" aria-label={tr('筛选站点')} value={siteId} onChange={(e) => { setSiteId(e.target.value); setPage(1); setLogPage(1); }}><option value="">{tr('全部站点')}</option>{data?.sites.map((site) => <option value={site.id} key={site.id}>{site.name}</option>)}</select></label>;
  const filters = <div className="iq-filters">{siteFilter}{tab === 'keys' ? <>
    <label>{tr('搜索')}<input className="input" aria-label={tr('搜索 Key')} placeholder={tr('Key、模型或分组')} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></label>
    <label>{tr('状态')}<select className="input" aria-label={tr('筛选 Key 状态')} value={keyState} onChange={(e) => { setKeyState(e.target.value); setPage(1); }}><option value="">{tr('全部状态')}</option><option value="eligible">{tr('允许检测')}</option><option value="blocked">{tr('降智禁用')}</option><option value="manual">{tr('手动禁用／不可用')}</option><option value="running">{tr('检测中／排队中')}</option></select></label>
  </> : <>
    <label>{tr('检测结论')}<select className="input" aria-label={tr('筛选检测结论')} value={logStatus} onChange={(e) => { setLogStatus(e.target.value); setLogPage(1); }}><option value="">{tr('全部结论')}</option>{Object.entries(QUALITY).map(([key, label]) => <option value={key} key={key}>{label()}</option>)}</select></label>
    {logKeyId && <button className="btn btn-ghost" onClick={() => { setLogKeyId(''); setLogPage(1); }}>{tr('清除 Key 筛选：')}{targets.find((target) => target.id === logKeyId)?.keyName || logKeyId} ×</button>}
  </>}</div>;
  return <div className="animate-fade-in iq-page">
    <div className="page-header"><div><h2 className="page-title">{tr('降智检测')}</h2><p className="page-subtitle">{tr('鹈鹕骑行 · 按上游 Key 检测与观察，结果保留 7 天')}</p></div><div className="page-actions">
      <button className="btn btn-ghost" disabled={busy} onClick={() => void action(api.cancelIntelligenceTests, tr('已取消队列与进行中的检测'))}>{tr('停止检测')}</button>
      <button className="btn btn-primary" disabled={busy || !targets.some((target) => target.eligible && !target.running && !target.queued)} onClick={() => run(targets.filter((target) => !siteId || target.siteId === Number(siteId)).map((target) => target.id))}>{tr('检测')} {siteId ? tr('当前站点') : tr('全部符合条件的 Key')}</button>
    </div></div>
    {overview.error && <p className="iq-error" role="alert">{overview.error instanceof Error ? overview.error.message : tr('加载失败')} <button className="btn btn-ghost" onClick={() => void overview.refetch()}>{tr('重试')}</button></p>}
    <div className={`iq-mode-banner ${data?.settings.disableOnFailure ? 'is-enabled' : ''}`}><strong>{data?.settings.disableOnFailure ? tr('自动禁用已开启') : tr('观察模式')}</strong><span>{data?.settings.disableOnFailure ? tr('连续明确降智达到本轮上限后禁用；正常后解除降智禁用。') : tr('仅记录新检测结果，不新增降智禁用。')} {tr('手动禁用始终优先。')}</span></div>
    <div className="iq-stats"><div><strong>{targets.length}</strong><span>{tr('上游 Key')}</span></div><div><strong>{targets.filter((target) => target.eligible).length}</strong><span>{tr('允许检测')}</span></div><div><strong>{targets.filter((target) => target.blocked).length}</strong><span>{tr('降智禁用')}</span></div><div><strong>{targets.filter((target) => target.running || target.queued).length}</strong><span>{tr('检测／排队')}</span></div></div>
    <div className="iq-tabs" role="tablist" aria-label={tr('降智检测功能')}>{([['keys', () => tr('Key 管理')], ['logs', () => tr('检测记录')], ['settings', () => tr('检测配置')]] as const).map(([value, label]) => <button key={value} role="tab" aria-selected={tab === value} className={tab === value ? 'active' : ''} onClick={() => setTab(value)}>{label()}</button>)}</div>
    {tab !== 'settings' && <ResponsiveFilterPanel isMobile={isMobile} mobileOpen={filterOpen} onMobileOpen={() => setFilterOpen(true)} onMobileClose={() => setFilterOpen(false)} mobileTitle={tr('筛选检测')} mobileContent={filters} desktopContent={filters} />}
    {tab === 'settings' ? data && <div className="card"><SettingsPanel key={settingsRevision} initial={data.settings} sites={data.sites} saving={busy} onSave={saveSettings} /></div>
      : tab === 'keys' ? <>
        {overview.isLoading ? <div className="card iq-empty">{tr('正在读取 Key…')}</div> : !visible.length ? <div className="card iq-empty">{tr('没有符合筛选条件的 Key')}</div> : isMobile ? <div className="mobile-card-list">{visible.map((target) => <MobileCard key={target.id} title={target.keyName} subtitle={`${target.siteName} · ${target.keyMasked}`} headerActions={keyStatus(target)}>
          <MobileField label={tr('最近结论')} value={qualityBadge(target.lastQuality)} /><MobileField label={tr('分组倍率')} value={`${target.group || tr('默认分组')} · ${target.rate ?? '?'}×`} /><MobileField label={tr('检测状态')} value={target.reason} stacked /><MobileField label={tr('最近检测')} value={formatDateTimeLocal(target.lastRunAt)} />
          <KeyControls key={`${target.id}:${target.policy.mode}:${target.policy.model}`} target={target} busy={busy} onSave={saveKey} onRun={(id) => run([id])} onLogs={showLogs} />
        </MobileCard>)}</div> : <div className="card iq-table-wrap"><table className="data-table"><thead><tr><th>{tr('站点 / Key')}</th><th>{tr('状态与结论')}</th><th>{tr('检测计划')}</th><th>{tr('Key 配置与操作')}</th></tr></thead><tbody>{visible.map((target) => <tr key={target.id}>
          <td><strong>{target.siteName}</strong><div>{target.keyName}</div><code className="iq-muted">{target.keyMasked}</code><div className="iq-muted">{target.group || tr('默认分组')} · {target.rate === null ? tr('倍率未知') : `${target.rate}×`}</div></td>
          <td>{keyStatus(target)}<div className="iq-verdict">{qualityBadge(target.lastQuality)}</div>{target.lastModel && <small className="iq-muted">{target.lastModel}</small>}<p className="iq-reason" title={target.lastReason || ''}>{target.lastReason || tr('暂无检测结果')}</p></td>
          <td><p className="iq-reason">{target.reason}</p><small className="iq-muted">{tr('间隔')} {target.intervalHours} {tr('小时')}<br />{tr('上次：')}{formatDateTimeLocal(target.lastRunAt)}<br />{tr('下次：')}{target.nextRunAt ? formatDateTimeLocal(target.nextRunAt) : tr('未安排')}</small></td>
          <td><KeyControls key={`${target.id}:${target.policy.mode}:${target.policy.model}`} target={target} busy={busy} onSave={saveKey} onRun={(id) => run([id])} onLogs={showLogs} /></td>
        </tr>)}</tbody></table></div>}
        <PaginationControls page={safePage} totalPages={Math.max(1, Math.ceil(filtered.length / pageSize))} onPageChange={setPage} pageSize={pageSize} onPageSizeChange={(size) => { setPageSize(size); setPage(1); setLogPage(1); }} totalItems={filtered.length} />
      </> : <>
        {logs.error && <p role="alert" className="iq-error">{logs.error instanceof Error ? logs.error.message : tr('读取记录失败')}</p>}
        {logs.isLoading ? <div className="card iq-empty">{tr('正在读取检测记录…')}</div> : !logs.data?.items.length ? <div className="card iq-empty">{tr('暂无检测记录。配置模型和参与方式后，可手动检测。')}</div> : isMobile ? <div className="mobile-card-list">{logs.data.items.map((log) => <MobileCard key={log.id} title={`${log.siteName} / ${log.keyName}`} subtitle={formatDateTimeLocal(log.startedAt)} headerActions={qualityBadge(log.status)} footerActions={<button className="btn btn-ghost" onClick={() => setPreviewId(log.id)}>{tr('查看结果与作品')}</button>}>
          <MobileField label={tr('模型')} value={log.model} /><MobileField label={tr('本轮尝试')} value={tr('第 {n} 次').replace('{n}', String(log.attempt))} /><MobileField label={tr('原因')} value={log.reason || tr('正在检测…')} stacked />
        </MobileCard>)}</div> : <div className="card iq-table-wrap"><table className="data-table"><thead><tr><th>{tr('开始时间')}</th><th>{tr('站点 / Key')}</th><th>{tr('模型 / 倍率')}</th><th>{tr('本轮尝试')}</th><th>{tr('结论')}</th><th>{tr('结果')}</th></tr></thead><tbody>{logs.data.items.map((log) => <tr key={log.id}>
          <td>{formatDateTimeLocal(log.startedAt)}</td><td><strong>{log.siteName}</strong><div>{log.keyName}</div></td><td>{log.model}<div className="iq-muted">{log.rate === null ? tr('倍率未知') : `${log.rate}×`}</div></td><td>{tr('第 {n} 次').replace('{n}', String(log.attempt))}</td><td>{qualityBadge(log.status)}<p className="iq-reason" title={log.reason || ''}>{log.reason || tr('正在检测…')}</p></td><td><button className="btn btn-ghost btn-sm" onClick={() => setPreviewId(log.id)}>{log.hasHtml ? tr('预览作品') : tr('查看详情')}</button></td>
        </tr>)}</tbody></table></div>}
        <PaginationControls page={logPage} totalPages={Math.max(1, Math.ceil((logs.data?.total ?? 0) / pageSize))} onPageChange={setLogPage} pageSize={pageSize} onPageSizeChange={(size) => { setPageSize(size); setLogPage(1); setPage(1); }} totalItems={logs.data?.total ?? 0} />
      </>}
    {previewId && <ResultPreview id={previewId} onClose={() => setPreviewId(null)} />}
  </div>;
}
