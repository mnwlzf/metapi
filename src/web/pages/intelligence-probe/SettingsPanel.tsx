import { useState } from 'react';
import type { IntelligenceSettings } from '../../../server/contracts/intelligenceProbe.js';
import { tr } from '../../i18n.js';

export default function SettingsPanel({ initial, sites, saving, onSave }: {
  initial: IntelligenceSettings; sites: Array<{ id: number; name: string }>; saving: boolean;
  onSave: (settings: IntelligenceSettings) => Promise<void>;
}) {
  const [settings, setSettings] = useState(initial);
  const change = <K extends keyof IntelligenceSettings>(key: K, value: IntelligenceSettings[K]) => setSettings((old) => ({ ...old, [key]: value }));
  return <form className="iq-settings" onSubmit={(event) => { event.preventDefault(); void onSave(settings); }}>
    <div className="iq-section-heading"><h3>{tr('检测配置')}</h3><span>{tr('鹈鹕骑行 · 满血 AI')}</span></div>
    <p className="iq-muted">{tr('检测会把上游地址和 Key 发送给满血服务，并消耗上游额度。仅支持公网 HTTPS 和 Responses 接口。分类标准沿用满血服务；非 gpt-6-astra 模型的评估为参考结果，同样按返回的分类执行。')}</p>
    <div className="iq-grid">
      <label>{tr('默认检测模型')}<input className="input" value={settings.model} placeholder={tr('请输入模型名称')} onChange={(e) => change('model', e.target.value)} /><small>{tr('Key 未覆盖时使用此模型；仅检测自身模型列表中包含它的 Key。')}</small></label>
      <label>{tr('默认间隔（小时）')}<input className="input" type="number" min={1 / 60} max={8760} step="any" required value={settings.intervalHours} onChange={(e) => change('intervalHours', Number(e.target.value))} /></label>
      <label>{tr('每轮最多尝试次数')}<input className="input" type="number" min={1} max={10} required value={settings.maxAttempts} onChange={(e) => change('maxAttempts', Number(e.target.value))} /><small>{tr('连续明确降智才尝试下一次；正常、异常或无法判定即结束本轮。')}</small></label>
      <label>{tr('推理程度')}<select className="input" value={settings.reasoningEffort} onChange={(e) => change('reasoningEffort', e.target.value as IntelligenceSettings['reasoningEffort'])}><option value="low">low</option><option value="medium">medium</option><option value="high">high</option></select></label>
    </div>
    <label className="iq-toggle"><input type="checkbox" checked={settings.scheduled} onChange={(e) => change('scheduled', e.target.checked)} /><span>{tr('开启定时检测')}<small>{tr('关闭后仍可使用“立即检测”。')}</small></span></label>
    <div className={`iq-enforcement ${settings.disableOnFailure ? 'is-enabled' : ''}`}>
      <label className="iq-toggle"><input type="checkbox" checked={settings.disableOnFailure} onChange={(e) => change('disableOnFailure', e.target.checked)} /><span>{tr('检测不通过时禁用整个 Key')}<small>{settings.disableOnFailure ? tr('本轮所有尝试均明确降智时禁用；后续检测正常后自动解除降智禁用。') : tr('当前仅观察：保存结果，不新增降智禁用。可先观察几天后开启。')}</small></span></label>
      <p className="iq-muted">{tr('关闭此项不会解除已有降智禁用；检测正常才恢复。手动禁用的 Key 始终不检测、不自动恢复。开启后只对新检测生效。')}</p>
    </div>
    <div className="iq-section-heading"><h3>{tr('倍率自动筛选')}</h3></div>
    <label className="iq-toggle"><input type="checkbox" checked={settings.automatic} onChange={(e) => change('automatic', e.target.checked)} /><span>{tr('允许符合倍率条件的 Key 自动参与检测')}</span></label>
    <div className="iq-grid">
      <label>{tr('分组倍率下限')}<input className="input" type="number" min={0} step="any" value={settings.minRate ?? ''} placeholder={tr('不限')} onChange={(e) => change('minRate', e.target.value === '' ? null : Number(e.target.value))} /></label>
      <label>{tr('分组倍率上限')}<input className="input" type="number" min={0} step="any" value={settings.maxRate ?? ''} placeholder={tr('不限')} onChange={(e) => change('maxRate', e.target.value === '' ? null : Number(e.target.value))} /></label>
    </div>
    <p className="iq-muted">{tr('包含上下限；留空代表该边不限。倍率未知时跳过自动筛选。“强制检测”不受倍率限制；已被降智禁用的 Key 持续复测，直到通过。')}</p>
    <div className="iq-section-heading"><h3>{tr('站点检测间隔')}</h3><span>{tr('留空继承全局默认')}</span></div>
    <div className="iq-site-grid">{sites.map((site) => <label key={site.id}>{site.name}<input className="input" aria-label={`${site.name} ${tr('检测间隔')}`} type="number" min={1 / 60} max={8760} step="any" placeholder={`${tr('继承')} ${settings.intervalHours} ${tr('小时')}`} value={settings.sites[String(site.id)]?.intervalHours ?? ''} onChange={(e) => change('sites', { ...settings.sites, [String(site.id)]: { intervalHours: e.target.value === '' ? null : Number(e.target.value) } })} /></label>)}</div>
    <div className="iq-save"><span className="iq-muted">{tr('完整结果与作品最多保留 7 天，禁用状态独立保留。')}</span><button className="btn btn-primary" type="submit" disabled={saving}>{saving ? tr('保存中…') : tr('保存配置')}</button></div>
  </form>;
}
