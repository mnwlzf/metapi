import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { tr } from '../../i18n.js';
import type { ProfitDbConfigView, ProfitDbFields, ProfitDbTestResult } from '../../../server/shared/profit.js';

/**
 * The downstream platform connection.
 *
 * There is exactly one downstream platform — the one this installation's API keys
 * are distributed to — so this is a single form, not a per-site list. Host, port,
 * database, user and password are separate fields: a DSN typed into one box breaks
 * on any password containing `@`, `/` or `:`, and hides where the credentials go.
 *
 * Nothing here is required: without a connection the profit tabs keep working and
 * report the downstream side as unknown.
 */
export default function ProfitConnectionSettings({ onChanged }: { onChanged: () => void }) {
  const [config, setConfig] = useState<ProfitDbConfigView | null>(null);
  const [fields, setFields] = useState<ProfitDbFields>({ host: '', port: '5432', database: 'sub2api', user: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ProfitDbTestResult | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await api.getProfitDbConfig();
        if (cancelled) return;
        setConfig(loaded);
        // Prefill everything except the password, which is never sent back.
        setFields({
          host: loaded.host ?? '',
          port: loaded.port ?? '5432',
          database: loaded.database ?? '',
          user: loaded.user ?? '',
          password: '',
        });
      } catch {
        if (!cancelled) setError(tr('读取连接配置失败'));
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const complete = useMemo(() => (
    fields.host.trim().length > 0 && fields.database.trim().length > 0 && fields.user.trim().length > 0
  ), [fields]);

  const patch = (next: Partial<ProfitDbFields>) => {
    setFields((current) => ({ ...current, ...next }));
    setResult(null);
  };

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

  const passwordHint = config?.configured
    ? tr('密码已保存，留空表示保持不变')
    : tr('只读账号的密码');

  return (
    <section className="card profit-section">
      <div className="profit-section-header">
        <div>
          <h3>{tr('下游平台连接')}</h3>
          <p>{tr('下游是本项目 apikey 分发到的那一个平台。未配置时只会显示为未知，不会影响其它页面。')}</p>
        </div>
        {config?.configured
          ? <span className="profit-badge is-success">{tr('已配置')}</span>
          : <span className="profit-badge is-muted">{tr('未配置')}</span>}
      </div>

      <div className="profit-notice">
        {tr('需要 PostgreSQL 只读账号，至少具备 usage_logs、groups、users 三张表的 SELECT 权限。')}
      </div>

      <div className="profit-db-form">
        <label>
          <span>{tr('主机')}</span>
          <input
            value={fields.host}
            placeholder="127.0.0.1"
            aria-label={tr('主机')}
            onChange={(event) => patch({ host: event.target.value })}
          />
        </label>
        <label>
          <span>{tr('端口')}</span>
          <input
            value={fields.port}
            inputMode="numeric"
            placeholder="5432"
            aria-label={tr('端口')}
            onChange={(event) => patch({ port: event.target.value })}
          />
        </label>
        <label>
          <span>{tr('数据库')}</span>
          <input
            value={fields.database}
            placeholder="sub2api"
            aria-label={tr('数据库')}
            onChange={(event) => patch({ database: event.target.value })}
          />
        </label>
        <label>
          <span>{tr('用户名')}</span>
          <input
            value={fields.user}
            placeholder="metapi_ro"
            aria-label={tr('用户名')}
            onChange={(event) => patch({ user: event.target.value })}
          />
        </label>
        <label>
          <span>{tr('密码')}</span>
          <input
            type="password"
            value={fields.password}
            placeholder={passwordHint}
            aria-label={tr('密码')}
            onChange={(event) => patch({ password: event.target.value })}
          />
        </label>
      </div>

      <div className="profit-connection-actions">
        <button
          type="button"
          className="btn btn-ghost"
          disabled={busy || !complete}
          onClick={() => void run(async () => {
            setResult(await api.testProfitDbConfig(fields));
          })}
        >
          {tr('测试连接')}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !complete}
          onClick={() => void run(async () => {
            const saved = await api.saveProfitDbConfig(fields);
            setConfig(saved);
            setFields((current) => ({ ...current, password: '' }));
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
              setFields({ host: '', port: '5432', database: '', user: '', password: '' });
              setResult(null);
              onChanged();
            })}
          >
            {tr('清除')}
          </button>
        )}
      </div>

      {config?.configured && (
        <div className="profit-connection-hint">
          {tr('当前连接')}：{config.user}@{config.host}{config.port ? `:${config.port}` : ''}/{config.database}
        </div>
      )}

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
