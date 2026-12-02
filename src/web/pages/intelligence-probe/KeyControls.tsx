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
  return <div className="iq-key-controls">
    <label>{tr('参与方式')}<select className="input" aria-label={`${target.keyName} ${tr('参与方式')}`} value={policy.mode} onChange={(e) => setPolicy((old) => ({ ...old, mode: e.target.value as IntelligenceKeyPolicy['mode'] }))}>
      <option value="auto">{tr('跟随倍率规则')}</option><option value="force">{tr('强制检测')}</option><option value="exclude">{tr('不检测')}</option>
    </select></label>
    <label>{tr('检测模型')}<select className="input" aria-label={`${target.keyName} ${tr('检测模型')}`} value={policy.model ?? ''} onChange={(e) => setPolicy((old) => ({ ...old, model: e.target.value || null }))}>
      <option value="">{tr('继承默认模型')}</option>
      {policy.model && !target.models.includes(policy.model) && <option value={policy.model} disabled>{policy.model}（{tr('已不在模型列表')}）</option>}
      {target.models.map((model) => <option key={model} value={model}>{model}</option>)}
    </select><small>{tr('已存储模型')} {target.models.length} · {tr('当前')} {target.model || tr('未指定')}</small></label>
    <div className="iq-row-actions">
      <button className="btn btn-primary btn-sm" disabled={!dirty || busy} onClick={() => void onSave(target.id, policy)}>{tr('保存')}</button>
      <button className="btn btn-ghost btn-sm" disabled={dirty || busy || !target.eligible || target.running || target.queued} onClick={() => onRun(target.id)}>{target.running ? tr('检测中…') : target.queued ? tr('排队中') : tr('立即检测')}</button>
      <button className="btn btn-ghost btn-sm" onClick={() => onLogs(target.id)}>{tr('记录')}</button>
    </div>
  </div>;
}
