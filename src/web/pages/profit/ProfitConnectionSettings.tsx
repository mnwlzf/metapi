import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { tr } from '../../i18n.js';
import type { ProfitDbConfigView, ProfitDbTestResult } from '../../../server/shared/profit.js';

type SiteRef = { siteId: number; siteName: string };

type SiteState = {
  config: ProfitDbConfigView | null;
  draft: string;
  busy: boolean;
  result: ProfitDbTestResult | null;
  error: string;
};

const EMPTY: SiteState = { config: null, draft: '', busy: false, result: null, error: '' };

/**
 * Per-site read-only database connection.
 *
 * Nothing here is required: a site without a connection simply shows "未配置",
 * and the profit tabs keep working with the downstream side reported as unknown.
 */
export default function ProfitConnectionSettings({ sites, onChanged }: { sites: SiteRef[]; onChanged: () => void }) {
  const [state, setState] = useState<Record<number, SiteState>>({});

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const entries = await Promise.all(sites.map(async (site) => {
        try {
          const config = await api.getProfitDbConfig(site.siteId);
          return [site.siteId, { ...EMPTY, config }] as const;
        } catch {
          return [site.siteId, { ...EMPTY, error: tr('读取连接配置失败') }] as const;
        }
      }));
      if (!cancelled) setState(Object.fromEntries(entries));
    })();
    return () => { cancelled = true; };
  }, [sites]);

  const patch = (siteId: number, next: Partial<SiteState>) => {
    setState((current) => ({ ...current, [siteId]: { ...(current[siteId] ?? EMPTY), ...next } }));
  };

  const run = async (siteId: number, action: () => Promise<void>) => {
    patch(siteId, { busy: true, error: '' });
    try {
      await action();
    } catch (error) {
      patch(siteId, { error: error instanceof Error ? error.message : tr('操作失败') });
    } finally {
      patch(siteId, { busy: false });
    }
  };

  return (
    <section className="card profit-section">
      <div className="profit-section-header">
        <div>
          <h3>{tr('下游数据库连接')}</h3>
          <p>{tr('下游消费来自 sub2api 数据库的只读查询。未配置的站点只会显示为未知，不会影响其它页面。')}</p>
        </div>
      </div>

      <div className="profit-notice">
        {tr('需要 PostgreSQL 只读账号，至少具备 usage_logs、groups、users 三张表的 SELECT 权限。')}
      </div>

      {sites.length === 0 && <div className="profit-empty">{tr('还没有可配置的 sub2api 站点。')}</div>}

      <div className="profit-connection-list">
        {sites.map((site) => {
          const item = state[site.siteId] ?? EMPTY;
          return (
            <div className="profit-connection" key={site.siteId}>
              <div className="profit-connection-head">
                <strong>{site.siteName}</strong>
                {item.config?.configured ? (
                  <span className="profit-badge is-success">
                    {tr('已配置')} · {item.config.host} / {item.config.database}
                  </span>
                ) : (
                  <span className="profit-badge is-muted">{tr('未配置')}</span>
                )}
              </div>

              <div className="profit-connection-form">
                <input
                  type="password"
                  value={item.draft}
                  placeholder={item.config?.configured ? tr('输入新的连接串以替换（不会回显已保存的密码）') : 'postgres://user:pass@host:5432/sub2api'}
                  aria-label={`${site.siteName} ${tr('只读连接串')}`}
                  onChange={(event) => patch(site.siteId, { draft: event.target.value, result: null })}
                />
                <div className="profit-connection-actions">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={item.busy || !item.draft.trim()}
                    onClick={() => void run(site.siteId, async () => {
                      const result = await api.testProfitDbConfig(site.siteId, item.draft.trim());
                      patch(site.siteId, { result });
                    })}
                  >
                    {tr('测试连接')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={item.busy || !item.draft.trim()}
                    onClick={() => void run(site.siteId, async () => {
                      const config = await api.saveProfitDbConfig(site.siteId, item.draft.trim());
                      patch(site.siteId, { config, draft: '', result: null });
                      onChanged();
                    })}
                  >
                    {tr('保存')}
                  </button>
                  {item.config?.configured && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={item.busy}
                      onClick={() => void run(site.siteId, async () => {
                        const config = await api.clearProfitDbConfig(site.siteId);
                        patch(site.siteId, { config, draft: '', result: null });
                        onChanged();
                      })}
                    >
                      {tr('清除')}
                    </button>
                  )}
                </div>
              </div>

              {item.error && <div className="profit-connection-error">{item.error}</div>}
              {item.result && <TestResult result={item.result} />}
            </div>
          );
        })}
      </div>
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
