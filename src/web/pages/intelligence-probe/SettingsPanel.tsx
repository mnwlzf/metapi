import { useState } from 'react';
import type { IntelligenceSettings } from '../../../server/contracts/intelligenceProbe.js';
import { tr } from '../../i18n.js';

type SwitchRowProps = {
  title: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  tone?: 'default' | 'danger';
};

function SwitchRow({ title, description, checked, onChange, tone = 'default' }: SwitchRowProps) {
  return <label className={`iq-switch-row${tone === 'danger' ? ' is-danger' : ''}${checked ? ' is-on' : ''}`}>
    <span className="iq-switch-text">
      <span className="iq-switch-title">{title}</span>
      <span className="iq-switch-desc">{description}</span>
    </span>
    <input type="checkbox" className="iq-switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
  </label>;
}

export default function SettingsPanel({ initial, sites, saving, onSave }: {
  initial: IntelligenceSettings; sites: Array<{ id: number; name: string }>; saving: boolean;
  onSave: (settings: IntelligenceSettings) => Promise<void>;
}) {
  const [settings, setSettings] = useState(initial);
  const change = <K extends keyof IntelligenceSettings>(key: K, value: IntelligenceSettings[K]) => setSettings((old) => ({ ...old, [key]: value }));
  const dirty = JSON.stringify(settings) !== JSON.stringify(initial);
  const overriddenSites = sites.filter((site) => settings.sites[String(site.id)]?.intervalHours != null).length;
  return <form className="iq-settings" onSubmit={(event) => { event.preventDefault(); void onSave(settings); }}>
    <div className="iq-settings-head">
      <div>
        <h3>{tr('检测配置')}</h3>
        <p>{tr('检测会把上游地址和 Key 发送给满血服务并消耗上游额度；仅支持公网 HTTPS 与 Responses 接口。')}</p>
      </div>
      <span className="iq-settings-badge">{tr('鹈鹕骑行 · 满血 AI')}</span>
    </div>

    <div className="iq-settings-grid">
      <div className="iq-settings-main">
        <section className="iq-section">
          <header className="iq-section-head">
            <h4>{tr('检测参数')}</h4>
            <p>{tr('决定用什么模型、多久跑一次、每轮最多尝试几次。')}</p>
          </header>
          <div className="iq-field-grid">
            <label className="iq-field">
              <span>{tr('默认检测模型')}</span>
              <input className="iq-input" value={settings.model} placeholder={tr('例如 gpt-6-astra')} onChange={(event) => change('model', event.target.value)} />
              <small>{tr('Key 未单独指定时使用；只有模型列表包含它的 Key 才会参与。')}</small>
            </label>
            <label className="iq-field">
              <span>{tr('默认间隔（小时）')}</span>
              <input className="iq-input" type="number" min={1 / 60} max={8760} step="any" required value={settings.intervalHours}
                onChange={(event) => change('intervalHours', Number(event.target.value))} />
              <small>{tr('站点可在下方单独覆盖这个间隔。')}</small>
            </label>
            <label className="iq-field">
              <span>{tr('每轮最多尝试次数')}</span>
              <input className="iq-input" type="number" min={1} max={10} required value={settings.maxAttempts}
                onChange={(event) => change('maxAttempts', Number(event.target.value))} />
              <small>{tr('只有连续明确降智才重试；正常、异常或无法判定即结束本轮。')}</small>
            </label>
            <label className="iq-field">
              <span>{tr('推理程度')}</span>
              <select className="iq-input" value={settings.reasoningEffort}
                onChange={(event) => change('reasoningEffort', event.target.value as IntelligenceSettings['reasoningEffort'])}>
                <option value="low">low · {tr('最快')}</option>
                <option value="medium">medium · {tr('平衡')}</option>
                <option value="high">high · {tr('最细')}</option>
              </select>
              <small>{tr('等级越高，单次检测耗时越长。')}</small>
            </label>
          </div>
        </section>

        <section className="iq-section">
          <header className="iq-section-head">
            <h4>{tr('执行策略')}</h4>
            <p>{tr('控制什么时候检测，以及检测不通过时是否动手禁用。')}</p>
          </header>
          <div className="iq-switch-list">
            <SwitchRow title={tr('开启定时检测')} description={tr('关闭后仍可使用“立即检测”，队列与历史记录都保留。')}
              checked={settings.scheduled} onChange={(next) => change('scheduled', next)} />
            <SwitchRow title={tr('检测不通过时禁用整个 Key')} tone="danger"
              description={settings.disableOnFailure
                ? tr('本轮所有尝试都明确降智时禁用；后续检测正常后自动解除降智禁用。')
                : tr('当前只观察：保存结果，不新增降智禁用。建议先观察几天再开启。')}
              checked={settings.disableOnFailure} onChange={(next) => change('disableOnFailure', next)} />
            <SwitchRow title={tr('允许符合倍率条件的 Key 自动参与检测')}
              description={tr('只影响“跟随倍率规则”的 Key；“强制检测”不受倍率限制，已被降智禁用的 Key 会持续复测。')}
              checked={settings.automatic} onChange={(next) => change('automatic', next)} />
          </div>
          <div className={`iq-rate-box${settings.automatic ? '' : ' is-disabled'}`}>
            <div className="iq-rate-head">
              <span className="iq-rate-title">{tr('倍率自动筛选范围')}</span>
              <span className="iq-rate-note">{settings.automatic ? tr('包含上下限，留空代表该边不限') : tr('自动筛选已关闭，范围暂不生效')}</span>
            </div>
            <div className="iq-rate-fields">
              <label className="iq-field">
                <span>{tr('分组倍率下限')}</span>
                <input className="iq-input" type="number" min={0} step="any" value={settings.minRate ?? ''} placeholder={tr('不限')}
                  disabled={!settings.automatic}
                  onChange={(event) => change('minRate', event.target.value === '' ? null : Number(event.target.value))} />
              </label>
              <span className="iq-rate-dash" aria-hidden="true">–</span>
              <label className="iq-field">
                <span>{tr('分组倍率上限')}</span>
                <input className="iq-input" type="number" min={0} step="any" value={settings.maxRate ?? ''} placeholder={tr('不限')}
                  disabled={!settings.automatic}
                  onChange={(event) => change('maxRate', event.target.value === '' ? null : Number(event.target.value))} />
              </label>
            </div>
            <p className="iq-rate-hint">{tr('倍率未知的 Key 会被自动筛选跳过。')}</p>
          </div>
        </section>

        <section className="iq-section">
          <header className="iq-section-head">
            <h4>{tr('站点检测间隔')}</h4>
            <p>{tr('留空继承全局默认（当前 {h} 小时）；{n} 个站点已单独设置。')
              .replace('{h}', String(settings.intervalHours)).replace('{n}', String(overriddenSites))}</p>
          </header>
          <div className="iq-site-grid">
            {sites.map((site) => <label className="iq-site-field" key={site.id}>
              <span className="iq-site-name" title={site.name}>{site.name}</span>
              <span className="iq-site-input">
                <input className="iq-input" aria-label={`${site.name} ${tr('检测间隔')}`} type="number" min={1 / 60} max={8760} step="any"
                  placeholder={`${tr('继承')} ${settings.intervalHours}`}
                  value={settings.sites[String(site.id)]?.intervalHours ?? ''}
                  onChange={(event) => change('sites', { ...settings.sites, [String(site.id)]: { intervalHours: event.target.value === '' ? null : Number(event.target.value) } })} />
                <span className="iq-site-unit">{tr('小时')}</span>
              </span>
            </label>)}
          </div>
        </section>
      </div>

      <aside className="iq-settings-side">
        <div className="iq-summary">
          <h4>{tr('当前生效配置')}</h4>
          <dl>
            <div><dt>{tr('运行方式')}</dt><dd>{settings.disableOnFailure ? tr('检测不通过时禁用') : tr('观察模式')}</dd></div>
            <div><dt>{tr('默认模型')}</dt><dd title={settings.model}>{settings.model || tr('未指定')}</dd></div>
            <div><dt>{tr('检测间隔')}</dt><dd>{settings.intervalHours} {tr('小时')}</dd></div>
            <div><dt>{tr('每轮尝试')}</dt><dd>{tr('最多 {n} 次').replace('{n}', String(settings.maxAttempts))}</dd></div>
            <div><dt>{tr('推理程度')}</dt><dd>{settings.reasoningEffort}</dd></div>
            <div><dt>{tr('定时检测')}</dt><dd>{settings.scheduled ? tr('已开启') : tr('已关闭')}</dd></div>
          </dl>
          <p className="iq-summary-note">{tr('完整结果与作品最多保留 7 天，禁用状态独立保留。手动禁用的 Key 始终不检测、不自动恢复。')}</p>
        </div>
        <div className="iq-save-bar">
          <span className={`iq-dirty${dirty ? ' is-dirty' : ''}`}>{dirty ? tr('有未保存的修改') : tr('所有修改已保存')}</span>
          <div className="iq-save-actions">
            {dirty && <button type="button" className="btn btn-ghost btn-outline" disabled={saving} onClick={() => setSettings(initial)}>{tr('撤销')}</button>}
            <button className="btn btn-primary" type="submit" disabled={saving}>{saving ? tr('保存中…') : tr('保存配置')}</button>
          </div>
        </div>
      </aside>
    </div>
  </form>;
}
