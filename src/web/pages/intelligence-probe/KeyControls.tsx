import { useState } from 'react';
import type { IntelligenceTarget, IntelligenceKeyPolicy } from '../../../server/contracts/intelligenceProbe.js';
import { tr } from '../../i18n.js';

export default function KeyControls({ target, busy, onSave, onRun, onLogs }: {
  target: IntelligenceTarget; busy: boolean;
  onSave: (id: string, policy: IntelligenceKeyPolicy) => Promise<void>;
  onRun: (id: string) => void; onLogs: (id: string) => void;
}) {
  const [policy, setPolicy] = useState(target.policy);
  const dirty = policy.mode !== target.policy.mode || policy.model !== target.policy.model;
  const runnable = target.eligible && !target.running && !target.queued;
  return <div className="iq-key-controls">
    <label className="iq-field">
      <span>{tr('参与方式')}</span>
      <select className="iq-input" aria-label={`${target.keyName} ${tr('参与方式')}`} value={policy.mode}
        onChange={(event) => setPolicy((old) => ({ ...old, mode: event.target.value as IntelligenceKeyPolicy['mode'] }))}>
        <option value="auto">{tr('跟随倍率规则')}</option>
        <option value="force">{tr('强制检测')}</option>
        <option value="exclude">{tr('不检测')}</option>
      </select>
    </label>
    <label className="iq-field">
      <span>{tr('检测模型')}</span>
      <select className="iq-input" aria-label={`${target.keyName} ${tr('检测模型')}`} value={policy.model ?? ''}
        title={policy.model ? `${tr('仅对当前 Key 生效：')}${policy.model}` : tr('沿用检测配置里的默认模型')}
        onChange={(event) => setPolicy((old) => ({ ...old, model: event.target.value || null }))}>
        <option value="">{tr('继承默认模型')}</option>
        {policy.model && !target.models.includes(policy.model) && <option value={policy.model} disabled>{policy.model}（{tr('已不在模型列表')}）</option>}
        {target.models.map((model) => <option key={model} value={model}>{model}</option>)}
      </select>
    </label>
    <div className="iq-row-actions">
      {dirty
        ? <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void onSave(target.id, policy)}>{tr('保存')}</button>
        : <span className="iq-saved" title={tr('参与方式与检测模型已同步')}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7" /></svg>
          {tr('已保存')}
        </span>}
      <button type="button" className="btn btn-ghost btn-outline" disabled={dirty || busy || !runnable} onClick={() => onRun(target.id)}
        title={dirty ? tr('先保存配置再检测') : !target.eligible ? target.reason : undefined}>
        {target.running ? tr('检测中…') : target.queued ? tr('排队中') : tr('立即检测')}
      </button>
      <button type="button" className="btn btn-link" onClick={() => onLogs(target.id)}>{tr('记录')}</button>
    </div>
    {!target.models.length && <p className="iq-control-hint">{tr('该 Key 还没有同步到模型，只能使用默认模型。')}</p>}
  </div>;
}
