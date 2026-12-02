import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { tr } from '../../i18n.js';
import type { ProfitDbConfigView, ProfitDbTestResult } from '../../../server/shared/profit.js';

/**
 * The downstream platform connection.
 *
 * There is exactly one downstream platform — the one this installation's API keys
 * are distributed to — so this is a single form, not a per-site list. Nothing here
 * is required: without a connection the profit tabs keep working and report the
 * downstream side as unknown.
 */
export default function ProfitConnectionSettings({ onChanged }: { onChanged: () => void }) {
  const [config, setConfig] = useState<ProfitDbConfigView | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ProfitDbTestResult | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await api.getProfitDbConfig();
        if (!cancelled) setConfig(loaded);
      } catch {
        if (!cancelled) setError(tr('读取连接配置失败'));
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : tr('操作失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card profit-section">
      <div className="profit-section-header">
        <div>
          <h3>{tr('下游平台连接')}</h3>
          <p>{tr('下游是本项目 apikey 分发到的那一个平台。未配置时只会显示为未知，不会影响其它页面。')}</p>
        </div>
      </div>

      <div className="profit-notice">
        {tr('需要 PostgreSQL 只读账号，至少具备 usage_logs、groups、users 三张表的 SELECT 权限。')}
      </div>

      <div className="profit-connection-head">
        {config?.configured ? (
          <span className="profit-badge is-success">
            {tr('已配置')} · {config.host} / {config.database}
          </span>
        ) : (
          <span className="profit-badge is-muted">{tr('未配置')}</span>
        )}
      </div>

      <div className="profit-connection-form">
        <input
          type="password"
          value={draft}
          placeholder={config?.configured
            ? tr('输入新的连接串以替换（不会回显已保存的密码）')
            : 'postgres://user:pass@host:5432/sub2api'}
          aria-label={tr('只读连接串')}
          onChange={(event) => { setDraft(event.target.value); setResult(null); }}
        />
        <div className="profit-connection-actions">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy || !draft.trim()}
            onClick={() => void run(async () => {
              setResult(await api.testProfitDbConfig(draft.trim()));
            })}
          >
            {tr('测试连接')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !draft.trim()}
            onClick={() => void run(async () => {
              const saved = await api.saveProfitDbConfig(draft.trim());
              setConfig(saved);
              setDraft('');
              setResult(null);
              onChanged();
            })}
          >
            {tr('保存')}
          </button>
          {config?.configured && (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => void run(async () => {
                const cleared = await api.clearProfitDbConfig();
                setConfig(cleared);
                setDraft('');
                setResult(null);
                onChanged();
              })}
            >
              {tr('清除')}
            </button>
          )}
        </div>
      </div>

      {error && <div className="profit-connection-error">{error}</div>}
      {result && <TestResult result={result} />}
    </section>
  );
}

function TestResult({ result }: { result: ProfitDbTestResult }) {
  if (result.status === 'unconfigured') {
    return <div className="profit-connection-hint">{tr('尚未保存连接串，先填写再测试。')}</div>;
  }
  if (result.status === 'error') {
    return (
      <div className="profit-connection-error">
        {tr('连接失败')}{result.detail ? `：${result.detail}` : ''}
      </div>
    );
  }
  const missing = [
    !result.tables.usageLogs && 'usage_logs',
    !result.tables.groups && 'groups',
    !result.tables.users && 'users',
  ].filter(Boolean) as string[];

  return (
    <div className={`profit-connection-hint ${missing.length ? 'is-warning' : 'is-success'}`}>
      {tr('连接成功')} · {result.latencyMs}ms · PostgreSQL {result.serverVersion || '?'}
      {missing.length > 0
        ? ` · ${tr('缺少表权限')}：${missing.join(' / ')}`
        : ` · ${tr('三张表均可见')}`}
    </div>
  );
}
