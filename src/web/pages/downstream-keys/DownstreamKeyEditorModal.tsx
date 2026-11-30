import React, { useEffect, useMemo, useRef, useState } from 'react';
import CenteredModal from '../../components/CenteredModal.js';
import { api, type DownstreamAccessPreviewResponse } from '../../api.js';
import { generateDownstreamSkKey } from '../helpers/generateDownstreamSkKey.js';
import { previewModelRuleMatches, splitModelRuleLines } from '../helpers/modelRulePreview.js';
import { tr } from '../../i18n.js';

const DOWNSTREAM_KEY_PREFIX = 'sk-';

export type DownstreamAllowedCredentialRef =
  | {
    kind: 'account_token';
    siteId: number;
    accountId: number;
    tokenId: number;
  }
  | {
    kind: 'default_api_key';
    siteId: number;
    accountId: number;
  };

export type DownstreamKeyEditorForm = {
  name: string;
  key: string;
  description: string;
  groupName: string;
  tags: string[];
  maxCost: string;
  minUpstreamRate: string;
  maxUpstreamRate: string;
  maxRequests: string;
  maxRpm: string;
  maxInflight: string;
  maxDailyRequests: string;
  maxDailyCost: string;
  expiresAt: string;
  enabled: boolean;
  sensitiveWordDetection: 'inherit' | 'on' | 'off';
  selectedModels: string[];
  modelPatternsText: string;
  selectedGroupRouteIds: number[];
  siteWeightMultipliersText: string;
  allowedSiteIds: number[];
  allowedCredentialRefs: DownstreamAllowedCredentialRef[];
};

export type DownstreamSiteOption = {
  siteId: number;
  siteName: string;
  accountCount: number;
};

export type DownstreamCredentialOption = {
  key: string;
  ref: DownstreamAllowedCredentialRef;
  siteName: string;
  accountName: string;
  label: string;
  detail: string;
};

type RouteSelectorItem = {
  id: number;
  modelPattern: string;
  displayName?: string | null;
  enabled: boolean;
};

function parseTagText(value: string): string[] {
  return value
    .split(/[\r\n,，]+/g)
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeTags(values: string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const value = String(raw || '').trim();
    if (!value) continue;
    const normalized = value.slice(0, 32);
    const dedupeKey = normalized.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    result.push(normalized);
    if (result.length >= 20) break;
  }
  return result;
}

function uniqStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => String(value || '').trim()).filter(Boolean))];
}

function uniqIds(values: number[]): number[] {
  return [...new Set(values.map((value) => Number(value)).filter((value) => Number.isFinite(value) && value > 0).map((value) => Math.trunc(value)))];
}

function isExactModelPattern(modelPattern: string): boolean {
  const normalized = modelPattern.trim();
  if (!normalized) return false;
  if (normalized.toLowerCase().startsWith('re:')) return false;
  return !/[\*\?]/.test(normalized);
}

function isGroupRouteOption(route: RouteSelectorItem): boolean {
  return !isExactModelPattern(route.modelPattern);
}

function routeTitle(route: RouteSelectorItem): string {
  const displayName = (route.displayName || '').trim();
  return displayName || route.modelPattern;
}

function tagChipStyle(kind: 'normal' | 'accent' = 'normal'): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '2px 8px',
    borderRadius: 999,
    fontSize: 11,
    border: '1px solid var(--color-border-light)',
    color: kind === 'accent' ? 'var(--color-primary)' : 'var(--color-text-secondary)',
    background: kind === 'accent'
      ? 'color-mix(in srgb, var(--color-primary) 10%, transparent)'
      : 'var(--color-bg-card)',
  };
}

function buildAllowedCredentialRefKey(ref: DownstreamAllowedCredentialRef): string {
  return ref.kind === 'account_token'
    ? `${ref.kind}:${ref.siteId}:${ref.accountId}:${ref.tokenId}`
    : `${ref.kind}:${ref.siteId}:${ref.accountId}`;
}

function normalizeAllowedSiteIds(values: number[]): number[] {
  return uniqIds(values).sort((left, right) => left - right);
}

function normalizeAllowedCredentialRefs(values: DownstreamAllowedCredentialRef[]): DownstreamAllowedCredentialRef[] {
  const deduped = new Map<string, DownstreamAllowedCredentialRef>();
  for (const value of values) {
    if (!value || !Number.isFinite(value.siteId) || !Number.isFinite(value.accountId)) continue;
    if (value.kind === 'account_token') {
      if (!Number.isFinite(value.tokenId)) continue;
      const normalized: DownstreamAllowedCredentialRef = {
        kind: 'account_token',
        siteId: Math.trunc(value.siteId),
        accountId: Math.trunc(value.accountId),
        tokenId: Math.trunc(value.tokenId),
      };
      deduped.set(buildAllowedCredentialRefKey(normalized), normalized);
      continue;
    }
    const normalized: DownstreamAllowedCredentialRef = {
      kind: 'default_api_key',
      siteId: Math.trunc(value.siteId),
      accountId: Math.trunc(value.accountId),
    };
    deduped.set(buildAllowedCredentialRefKey(normalized), normalized);
  }
  return Array.from(deduped.values()).sort((left, right) => buildAllowedCredentialRefKey(left).localeCompare(buildAllowedCredentialRefKey(right)));
}

export function TagInput({
  tags,
  onChange,
  suggestions = [],
  placeholder,
}: {
  tags: string[];
  onChange: (tags: string[]) => void;
  suggestions?: string[];
  placeholder?: string;
}) {
  const [draft, setDraft] = useState('');

  useEffect(() => {
    setDraft('');
  }, [tags.length]);

  const commitDraft = () => {
    const nextTags = normalizeTags([...tags, ...parseTagText(draft)]);
    if (nextTags.length !== tags.length) {
      onChange(nextTags);
    }
    setDraft('');
  };

  const removeTag = (target: string) => {
    onChange(tags.filter((tag) => tag !== target));
  };

  const suggestionPool = suggestions.filter((tag) => !tags.some((current) => current.toLowerCase() === tag.toLowerCase())).slice(0, 12);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', background: 'var(--color-bg-inset)', padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {tags.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => removeTag(tag)}
              style={{ ...tagChipStyle('accent'), cursor: 'pointer' }}
              title={`移除 ${tag}`}
            >
              <span>{tag}</span>
              <span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitDraft}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              commitDraft();
            } else if (e.key === 'Backspace' && !draft && tags.length > 0) {
              e.preventDefault();
              onChange(tags.slice(0, -1));
            }
          }}
          placeholder={placeholder || tr('输入标签后按回车或逗号')}
          style={{ width: '100%', border: 'none', outline: 'none', background: 'transparent', color: 'var(--color-text-primary)', padding: 0, fontSize: 13, lineHeight: 1.45 }}
        />
      </div>
      {suggestionPool.length > 0 ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {suggestionPool.map((tag) => (
            <button
              key={tag}
              type="button"
              className="btn btn-ghost"
              style={{ ...tagChipStyle(), cursor: 'pointer' }}
              onClick={() => onChange(normalizeTags([...tags, tag]))}
            >
              {tag}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default function DownstreamKeyEditorModal({
  open,
  editingItem,
  form,
  onChange,
  onClose,
  onSave,
  saving,
  routeOptions,
  groupSuggestions,
  tagSuggestions,
  exclusionSourceLoading,
  siteOptions,
  credentialOptions,
}: {
  open: boolean;
  editingItem: { id: number } | null;
  form: DownstreamKeyEditorForm;
  onChange: (updater: (prev: DownstreamKeyEditorForm) => DownstreamKeyEditorForm) => void;
  onClose: () => void;
  onSave: () => void;
  saving: boolean;
  routeOptions: RouteSelectorItem[];
  groupSuggestions: string[];
  tagSuggestions: string[];
  exclusionSourceLoading: boolean;
  siteOptions: DownstreamSiteOption[];
  credentialOptions: DownstreamCredentialOption[];
}) {
  const [modelSearch, setModelSearch] = useState('');
  const [groupSearch, setGroupSearch] = useState('');
  const [siteSearch, setSiteSearch] = useState('');
  const [credentialSearch, setCredentialSearch] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Combined "what can this key reach" preview. Computed server-side so the
  // result cannot drift from the request-time gate; only the draft policy here
  // is local state. See downstreamKeyAccessPreviewService for the semantics.
  const [accessPreview, setAccessPreview] = useState<{
    loading: boolean;
    error: string | null;
    result: DownstreamAccessPreviewResponse | null;
  }>({ loading: false, error: null, result: null });
  const [accessPreviewSearch, setAccessPreviewSearch] = useState('');
  // `all` keeps the two verdicts in one list (reachable first); the chips let the
  // operator jump straight to "why is this model not usable".
  const [accessPreviewFilter, setAccessPreviewFilter] = useState<'all' | 'reachable' | 'blocked'>('all');
  const accessPreviewRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) {
      setModelSearch('');
      setGroupSearch('');
      setSiteSearch('');
      setCredentialSearch('');
      setAccessPreviewSearch('');
      setAccessPreviewFilter('all');
      setAdvancedOpen(false);
    }
  }, [open]);

  const exactModels = useMemo(
    () => uniqStrings(routeOptions.filter((item) => isExactModelPattern(item.modelPattern)).map((item) => item.modelPattern)).sort((a, b) => a.localeCompare(b)),
    [routeOptions],
  );
  const groupRouteOptions = useMemo(
    () => routeOptions.filter(isGroupRouteOption),
    [routeOptions],
  );
  const validGroupRouteIdSet = useMemo(
    () => new Set(groupRouteOptions.map((route) => route.id)),
    [groupRouteOptions],
  );
  const normalizedSelectedGroupRouteIds = useMemo(
    () => uniqIds(form.selectedGroupRouteIds.filter((id) => validGroupRouteIdSet.has(id))),
    [form.selectedGroupRouteIds, validGroupRouteIdSet],
  );

  const filteredModels = useMemo(() => {
    const keyword = modelSearch.trim().toLowerCase();
    if (!keyword) return exactModels;
    return exactModels.filter((model) => model.toLowerCase().includes(keyword));
  }, [exactModels, modelSearch]);

  const modelRuleLines = useMemo(
    () => splitModelRuleLines(form.modelPatternsText),
    [form.modelPatternsText],
  );
  const modelRulePreview = useMemo(
    () => previewModelRuleMatches(exactModels, modelRuleLines),
    [exactModels, modelRuleLines],
  );

  const filteredGroups = useMemo(() => {
    const keyword = groupSearch.trim().toLowerCase();
    if (!keyword) return groupRouteOptions;
    return groupRouteOptions.filter((route) => {
      const title = routeTitle(route).toLowerCase();
      return title.includes(keyword) || route.modelPattern.toLowerCase().includes(keyword);
    });
  }, [groupRouteOptions, groupSearch]);

  const filteredSites = useMemo(() => {
    const keyword = siteSearch.trim().toLowerCase();
    if (!keyword) return siteOptions;
    return siteOptions.filter((site) => site.siteName.toLowerCase().includes(keyword));
  }, [siteOptions, siteSearch]);

  const filteredCredentials = useMemo(() => {
    const keyword = credentialSearch.trim().toLowerCase();
    if (!keyword) return credentialOptions;
    return credentialOptions.filter((item) => (
      item.siteName.toLowerCase().includes(keyword)
      || item.accountName.toLowerCase().includes(keyword)
      || item.label.toLowerCase().includes(keyword)
      || item.detail.toLowerCase().includes(keyword)
    ));
  }, [credentialOptions, credentialSearch]);

  const selectedModelCount = form.selectedModels.length + form.modelPatternsText.split(/\r?\n/g).filter((pattern) => pattern.trim()).length;
  const selectedGroupCount = normalizedSelectedGroupRouteIds.length;

  useEffect(() => {
    if (!open || !advancedOpen) return;
    let cancelled = false;
    // Debounced: ticking several boxes fires one preview, not one per click.
    const timer = setTimeout(() => {
      setAccessPreview((prev) => ({ ...prev, loading: true, error: null }));
      api.previewDownstreamKeyAccess({
        supportedModels: [...form.selectedModels, ...splitModelRuleLines(form.modelPatternsText)],
        allowedRouteIds: normalizedSelectedGroupRouteIds,
        allowedSiteIds: form.allowedSiteIds,
        allowedCredentialRefs: form.allowedCredentialRefs as unknown as Array<Record<string, unknown>>,
        minUpstreamRate: form.minUpstreamRate,
        maxUpstreamRate: form.maxUpstreamRate,
      }).then((result) => {
        if (cancelled) return;
        setAccessPreview({ loading: false, error: null, result });
      }).catch((error: unknown) => {
        if (cancelled) return;
        setAccessPreview({
          loading: false,
          error: (error as Error)?.message || tr('预览失败'),
          result: null,
        });
      });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    open,
    advancedOpen,
    form.selectedModels,
    form.modelPatternsText,
    normalizedSelectedGroupRouteIds,
    form.allowedSiteIds,
    form.allowedCredentialRefs,
    form.minUpstreamRate,
    form.maxUpstreamRate,
  ]);

  const accessPreviewModels = useMemo(() => {
    const result = accessPreview.result;
    if (!result) return [] as DownstreamAccessPreviewResponse['models'];
    const keyword = accessPreviewSearch.trim().toLowerCase();
    const filtered = result.models.filter((entry) => (
      (!keyword || entry.model.toLowerCase().includes(keyword))
      && (accessPreviewFilter === 'all'
        || (accessPreviewFilter === 'reachable' ? entry.reachable : !entry.reachable))
    ));
    // Reachable first: the server returns models by type then name, which mixes
    // verdicts and buries the answer behind a scroll.
    return [...filtered].sort((left, right) => (
      Number(right.reachable) - Number(left.reachable) || left.model.localeCompare(right.model)
    ));
  }, [accessPreview.result, accessPreviewFilter, accessPreviewSearch]);
  const accessPreviewVisible = accessPreviewModels.slice(0, 150);
  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '10px 12px',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-sm)',
    background: 'var(--color-bg-inset)',
    color: 'var(--color-text-primary)',
    fontSize: 13,
    lineHeight: 1.45,
  };

  return (
    <CenteredModal
      open={open}
      onClose={onClose}
      title={editingItem ? tr('编辑下游密钥') : tr('新增下游密钥')}
      maxWidth={advancedOpen ? 1080 : 860}
      bodyStyle={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      footer={(
        <>
          <button onClick={onClose} className="btn btn-ghost" disabled={saving}>{tr('取消')}</button>
          <button onClick={onSave} className="btn btn-primary" disabled={saving}>
            {saving
              ? <><span className="spinner spinner-sm" style={{ borderTopColor: 'white', borderColor: 'rgba(255,255,255,0.3)' }} /> {tr('保存中...')}</>
              : (editingItem ? tr('保存修改') : tr('创建密钥'))}
          </button>
        </>
      )}
    >
      <div className="info-tip" style={{ marginBottom: 0 }}>{tr('支持为每个下游密钥独立配置分组、标签、额度与有效期。高级限制项可按需展开。')}</div>

      <div className="downstream-key-modal-grid" style={{ gridTemplateColumns: '1fr' }}>
        <div className="downstream-key-modal-field downstream-key-modal-field-full">
          <div className="downstream-key-modal-label">{tr('名称')}</div>
          <input value={form.name} onChange={(e) => onChange((prev) => ({ ...prev, name: e.target.value }))} placeholder={tr('例如：项目 A / 移动端')} style={inputStyle} />
        </div>
        <div className="downstream-key-modal-field">
          <div className="downstream-key-modal-label">{tr('下游密钥')}</div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'stretch', minWidth: 0 }}>
            <input
              value={form.key}
              onChange={(e) => onChange((prev) => ({ ...prev, key: e.target.value }))}
              placeholder="sk-..."
              style={{ ...inputStyle, flex: 1, minWidth: 0, fontFamily: 'var(--font-mono)' }}
            />
            <button
              type="button"
              className="btn btn-ghost"
              style={{ flexShrink: 0, whiteSpace: 'nowrap', alignSelf: 'stretch' }}
              onClick={() => onChange((prev) => ({ ...prev, key: generateDownstreamSkKey(DOWNSTREAM_KEY_PREFIX) }))}
            >{tr('随机')}</button>
          </div>
        </div>
        <div className="downstream-key-modal-field">
          <div className="downstream-key-modal-label">{tr('主分组')}</div>
          <input
            value={form.groupName}
            onChange={(e) => onChange((prev) => ({ ...prev, groupName: e.target.value }))}
            placeholder={tr('例如：VIP / 内部项目 / A组')}
            list="downstream-group-suggestions"
            style={inputStyle}
          />
        </div>
        <div className="downstream-key-modal-field">
          <div className="downstream-key-modal-label">{tr('请求额度')}</div>
          <input value={form.maxRequests} onChange={(e) => onChange((prev) => ({ ...prev, maxRequests: e.target.value }))} placeholder={tr('留空表示不限')} style={inputStyle} />
        </div>
        <div className="downstream-key-modal-field">
          <div className="downstream-key-modal-label">{tr('每分钟请求上限 (RPM)')}</div>
          <input value={form.maxRpm} onChange={(e) => onChange((prev) => ({ ...prev, maxRpm: e.target.value }))} placeholder={tr('留空表示不限')} style={inputStyle} />
        </div>
        <div className="downstream-key-modal-field">
          <div className="downstream-key-modal-label">{tr('最大并发请求数')} (In-Flight)</div>
          <input value={form.maxInflight} onChange={(e) => onChange((prev) => ({ ...prev, maxInflight: e.target.value }))} placeholder={tr('留空表示不限')} style={inputStyle} />
        </div>
        <div className="downstream-key-modal-field">
          <div className="downstream-key-modal-label">{tr('每日请求额度')}</div>
          <input value={form.maxDailyRequests} onChange={(e) => onChange((prev) => ({ ...prev, maxDailyRequests: e.target.value }))} placeholder={tr('留空表示不限，按天自动重置')} style={inputStyle} />
        </div>
        <div className="downstream-key-modal-field">
          <div className="downstream-key-modal-label">{tr('每日成本额度')}</div>
          <input value={form.maxDailyCost} onChange={(e) => onChange((prev) => ({ ...prev, maxDailyCost: e.target.value }))} placeholder={tr('留空表示不限，按天自动重置')} style={inputStyle} />
        </div>
        <div className="downstream-key-modal-field">
          <div className="downstream-key-modal-label">{tr('成本额度')}</div>
          <input value={form.maxCost} onChange={(e) => onChange((prev) => ({ ...prev, maxCost: e.target.value }))} placeholder={tr('留空表示不限')} style={inputStyle} />
        </div>
        <div className="downstream-key-modal-field">
          <div className="downstream-key-modal-label">{tr('上游倍率范围')}</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <input
              aria-label={tr('上游倍率下限')}
              value={form.minUpstreamRate}
              onChange={(e) => onChange((prev) => ({ ...prev, minUpstreamRate: e.target.value }))}
              placeholder={tr('下限，不限留空')}
              style={inputStyle}
            />
            <input
              aria-label={tr('上游倍率上限')}
              value={form.maxUpstreamRate}
              onChange={(e) => onChange((prev) => ({ ...prev, maxUpstreamRate: e.target.value }))}
              placeholder={tr('上限，不限留空')}
              style={inputStyle}
            />
          </div>
          <div className="downstream-key-modal-help">
            {tr('仅使用倍率处于所填范围内的上游分组；留空的一侧不限制。倍率取不到时按保守策略排除。')}
          </div>
        </div>
        <div className="downstream-key-modal-field">
          <div className="downstream-key-modal-label">{tr('过期时间')}</div>
          <input type="datetime-local" value={form.expiresAt} onChange={(e) => onChange((prev) => ({ ...prev, expiresAt: e.target.value }))} style={inputStyle} />
        </div>
        <label className="downstream-key-modal-toggle">
          <input type="checkbox" checked={form.enabled} onChange={(e) => onChange((prev) => ({ ...prev, enabled: e.target.checked }))} />
          <div>
            <div className="downstream-key-modal-toggle-title">{tr('创建后立即启用')}</div>
            <div className="downstream-key-modal-help">{tr('关闭后该密钥将无法继续分发请求')}</div>
          </div>
        </label>
        <label className="downstream-key-modal-field">
          <div>
            <div className="downstream-key-modal-toggle-title">{tr('敏感词检测（反探活）')}</div>
            <div className="downstream-key-modal-help">{tr('可跟随全局策略，也可为当前密钥强制开启或关闭。')}</div>
          </div>
          <select
            aria-label={tr('敏感词检测策略')}
            value={form.sensitiveWordDetection}
            onChange={(event) => onChange((prev) => ({
              ...prev,
              sensitiveWordDetection: event.target.value as DownstreamKeyEditorForm['sensitiveWordDetection'],
            }))}
            style={inputStyle}
          >
            <option value="inherit">{tr('跟随全局')}</option>
            <option value="on">{tr('强制开启')}</option>
            <option value="off">{tr('强制关闭')}</option>
          </select>
        </label>
      </div>

      <div className="downstream-key-modal-field downstream-key-modal-field-full">
        <div className="downstream-key-modal-label">{tr('备注说明')}</div>
        <textarea
          value={form.description}
          onChange={(e) => onChange((prev) => ({ ...prev, description: e.target.value }))}
          placeholder={tr('填写业务场景、负责人或限制说明')}
          style={{ ...inputStyle, minHeight: 84, resize: 'vertical' }}
        />
      </div>

      <div className="downstream-key-modal-field downstream-key-modal-field-full">
        <div className="downstream-key-modal-label">{tr('标签')}</div>
        <TagInput
          tags={form.tags}
          onChange={(tags) => onChange((prev) => ({ ...prev, tags }))}
          suggestions={tagSuggestions}
          placeholder={tr('输入标签后按回车或逗号，例如：移动端、VIP、项目A')}
        />
        <div className="downstream-key-modal-help">{tr('标签用于搜索、筛选和辅助归类，不影响路由与权限。')}</div>
      </div>

      <div className="downstream-key-advanced">
        <button type="button" className={`downstream-key-advanced-toggle ${advancedOpen ? 'is-open' : ''}`.trim()} onClick={() => setAdvancedOpen((value) => !value)}>
          <span>{tr('高级配置')}</span>
          <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{advancedOpen ? tr('收起') : tr('展开')}</span>
        </button>
        {advancedOpen ? (
          <div className="downstream-key-advanced-content">
            <div className="downstream-key-modal-field downstream-key-modal-field-full">
              <div className="downstream-key-modal-label">{tr('站点倍率 JSON')}</div>
              <textarea
                value={form.siteWeightMultipliersText}
                onChange={(e) => onChange((prev) => ({ ...prev, siteWeightMultipliersText: e.target.value }))}
                placeholder={tr('例如：{\n  "1": 1.2,\n  "7": 0.8\n}')}
                style={{ ...inputStyle, minHeight: 96, resize: 'vertical', fontFamily: 'var(--font-mono)' }}
              />
              <div className="downstream-key-modal-help">用于对特定站点做分发倍率微调；留空或 `{}` 表示走默认倍率。</div>
            </div>

            {/* Phones: lists and preview cannot sit side by side, so the summary
                jumps to the details instead of making the operator scroll. */}
            {accessPreview.result ? (
              <button
                type="button"
                className="downstream-key-preview-summary"
                onClick={() => accessPreviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              >
                <span>
                  {tr('可访问模型')}：{tr('可达')} <strong>{accessPreview.result.summary.reachable}</strong> · {tr('不可达')} {accessPreview.result.summary.blocked}
                </span>
                <span style={{ marginLeft: 'auto', color: 'var(--color-primary)' }}>{tr('查看明细')}</span>
              </button>
            ) : null}
            <div className="downstream-key-advanced-layout">
            <div className="downstream-key-advanced-grid" style={{ gridTemplateColumns: '1fr' }}>
              <div className="downstream-key-advanced-panel">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div>
                    <div className="downstream-key-modal-section-title">{tr('模型白名单')}</div>
                    <div className="downstream-key-modal-help">{tr('留空表示放行所有模型；可勾选精确模型，也可添加正则或通配规则。')}</div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button type="button" className="btn btn-ghost btn-outline" onClick={() => onChange((prev) => ({ ...prev, selectedModels: [...exactModels, ...prev.selectedModels.filter((model) => !isExactModelPattern(model))] }))}>{tr('全选')}</button>
          <button type="button" className="btn btn-ghost btn-outline" onClick={() => onChange((prev) => ({ ...prev, selectedModels: [], modelPatternsText: '' }))}>{tr('清空')}</button>
                  </div>
                </div>
                <div className="downstream-key-modal-meta">已选 {selectedModelCount} 个模型</div>
                <div className="toolbar-search" style={{ maxWidth: '100%' }}>
                  <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                  </svg>
                  <input value={modelSearch} onChange={(e) => setModelSearch(e.target.value)} placeholder={tr('搜索模型')} />
                </div>
                <label className="downstream-key-modal-field">
                  <span className="downstream-key-modal-label">{tr('模型匹配规则')}</span>
                  <textarea
                    aria-label={tr('模型匹配规则')}
                    value={form.modelPatternsText}
                    onChange={(e) => onChange((prev) => ({ ...prev, modelPatternsText: e.target.value }))}
                    placeholder={'re:^gpt-5.*$\nclaude-*'}
                    rows={3}
                    style={{ ...inputStyle, resize: 'vertical', fontFamily: 'var(--font-mono)' }}
                  />
                  <span className="downstream-key-modal-help">{tr('每行一条；正则以 re: 开头，普通规则支持 * 和 ? 通配。')}</span>
                  {modelRuleLines.length > 0 ? (
                    <span
                      className="downstream-key-rule-preview"
                      style={{ display: 'grid', gap: 2, fontSize: 12, lineHeight: 1.5 }}
                    >
                      {modelRulePreview.invalid.length > 0 ? (
                        <span style={{ color: 'var(--color-danger)' }}>
                          {tr('规则无效')}：
                          {modelRulePreview.invalid
                            .map((item) => `${item.rule}（${item.reason}）`)
                            .join('；')}
                        </span>
                      ) : null}
                      {modelRulePreview.matched.length > 0 ? (
                        <span>
                          <span style={{ color: 'var(--color-success)' }}>
                            {tr('规则命中')} {modelRulePreview.matched.length} {tr('个模型')}
                          </span>
                          <span style={{ color: 'var(--color-text-muted)' }}>
                            ：{modelRulePreview.matched.join('、')}
                          </span>
                        </span>
                      ) : (
                        <span style={{ color: 'var(--color-warning)' }}>
                          {tr('当前规则没有匹配到任何模型（按已配置的模型路由预览）')}
                        </span>
                      )}
                    </span>
                  ) : null}
                </label>
                <div style={{ maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {filteredModels.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{tr('暂无匹配模型')}</div>
                  ) : filteredModels.map((model) => {
                    const checked = form.selectedModels.includes(model);
                    return (
                      <label key={model} style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', padding: '8px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-border-light)', background: checked ? 'color-mix(in srgb, var(--color-primary) 10%, var(--color-bg-card))' : 'var(--color-bg-card)' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => onChange((prev) => ({
                            ...prev,
                            selectedModels: checked ? prev.selectedModels.filter((item) => item !== model) : [...prev.selectedModels, model],
                          }))}
                        />
                        <code style={{ color: 'var(--color-text-primary)', fontSize: 12 }}>{model}</code>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="downstream-key-advanced-panel">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div>
                    <div className="downstream-key-modal-section-title">{tr('群组范围')}</div>
                    <div className="downstream-key-modal-help">{tr('留空表示放行所有群组路由；勾选后仅允许所选群组。')}</div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button type="button" className="btn btn-ghost btn-outline" onClick={() => onChange((prev) => ({ ...prev, selectedGroupRouteIds: groupRouteOptions.map((route) => route.id) }))}>{tr('全选')}</button>
          <button type="button" className="btn btn-ghost btn-outline" onClick={() => onChange((prev) => ({ ...prev, selectedGroupRouteIds: [] }))}>{tr('清空')}</button>
                  </div>
                </div>
                <div className="downstream-key-modal-meta">已选 {selectedGroupCount} 个群组</div>
                <div className="toolbar-search" style={{ maxWidth: '100%' }}>
                  <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                  </svg>
                  <input value={groupSearch} onChange={(e) => setGroupSearch(e.target.value)} placeholder={tr('搜索群组或模型模式')} />
                </div>
                <div style={{ maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {filteredGroups.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{tr('暂无匹配群组')}</div>
                  ) : filteredGroups.map((route) => {
                    const checked = normalizedSelectedGroupRouteIds.includes(route.id);
                    return (
                      <label key={route.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', padding: '8px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-border-light)', background: checked ? 'color-mix(in srgb, var(--color-primary) 10%, var(--color-bg-card))' : 'var(--color-bg-card)' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => onChange((prev) => ({
                            ...prev,
                            selectedGroupRouteIds: checked
                              ? prev.selectedGroupRouteIds.filter((item) => item !== route.id)
                              : uniqIds([...prev.selectedGroupRouteIds.filter((item) => validGroupRouteIdSet.has(item)), route.id]),
                          }))}
                          style={{ marginTop: 2 }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ color: 'var(--color-text-primary)', fontSize: 13, fontWeight: 600 }}>
                            {routeTitle(route)}
                            {!route.enabled ? <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--color-danger)' }}>{tr('已禁用')}</span> : null}
                          </div>
                          <code style={{ display: 'block', marginTop: 4, fontSize: 11, color: 'var(--color-text-muted)' }}>{route.modelPattern}</code>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="downstream-key-advanced-panel">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div>
                    <div className="downstream-key-modal-section-title">{tr('允许站点')}</div>
                    <div className="downstream-key-modal-help">{tr('留空表示放行所有站点；勾选后仅允许所选站点，新增站点需手动补充。')}</div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button type="button" className="btn btn-ghost btn-outline" onClick={() => onChange((prev) => ({ ...prev, allowedSiteIds: normalizeAllowedSiteIds(siteOptions.map((site) => site.siteId)) }))}>{tr('全选')}</button>
          <button type="button" className="btn btn-ghost btn-outline" onClick={() => onChange((prev) => ({ ...prev, allowedSiteIds: [] }))}>{tr('清空')}</button>
                  </div>
                </div>
                <div className="downstream-key-modal-meta">已允许 {form.allowedSiteIds.length} 个站点</div>
                <div className="toolbar-search" style={{ maxWidth: '100%' }}>
                  <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                  </svg>
                  <input value={siteSearch} onChange={(e) => setSiteSearch(e.target.value)} placeholder={tr('搜索站点')} />
                </div>
                <div style={{ maxHeight: 240, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {exclusionSourceLoading ? (
                    <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{tr('加载站点与令牌中...')}</div>
                  ) : filteredSites.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{tr('暂无可允许站点')}</div>
                  ) : filteredSites.map((site) => {
                    const checked = form.allowedSiteIds.includes(site.siteId);
                    return (
                      <label key={site.siteId} style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', padding: '8px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-border-light)', background: checked ? 'color-mix(in srgb, var(--color-primary) 10%, var(--color-bg-card))' : 'var(--color-bg-card)' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => onChange((prev) => ({
                            ...prev,
                            allowedSiteIds: normalizeAllowedSiteIds(
                              e.target.checked
                                ? [...prev.allowedSiteIds, site.siteId]
                                : prev.allowedSiteIds.filter((item) => item !== site.siteId),
                            ),
                          }))}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ color: 'var(--color-text-primary)', fontSize: 13, fontWeight: 600 }}>{site.siteName}</div>
                          <div style={{ marginTop: 4, fontSize: 11, color: 'var(--color-text-muted)' }}>{site.accountCount} 个账号</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="downstream-key-advanced-panel">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div>
                    <div className="downstream-key-modal-section-title">{tr('允许 API Key/令牌')}</div>
                    <div className="downstream-key-modal-help">{tr('留空表示放行所有 API Key/令牌；勾选后仅允许所选凭证，新增凭证需手动补充。')}</div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button type="button" className="btn btn-ghost btn-outline" onClick={() => onChange((prev) => ({ ...prev, allowedCredentialRefs: normalizeAllowedCredentialRefs(credentialOptions.map((item) => item.ref)) }))}>{tr('全选')}</button>
          <button type="button" className="btn btn-ghost btn-outline" onClick={() => onChange((prev) => ({ ...prev, allowedCredentialRefs: [] }))}>{tr('清空')}</button>
                  </div>
                </div>
                <div className="downstream-key-modal-meta">已允许 {form.allowedCredentialRefs.length} 个凭证</div>
                <div className="toolbar-search" style={{ maxWidth: '100%' }}>
                  <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                  </svg>
                  <input value={credentialSearch} onChange={(e) => setCredentialSearch(e.target.value)} placeholder={tr('搜索站点 / 账号 / 令牌')} />
                </div>
                <div style={{ maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {exclusionSourceLoading ? (
                    <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{tr('加载站点与令牌中...')}</div>
                  ) : filteredCredentials.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{tr('暂无可允许 API Key/令牌')}</div>
                  ) : filteredCredentials.map((item) => {
                    const checked = form.allowedCredentialRefs.some((ref) => buildAllowedCredentialRefKey(ref) === buildAllowedCredentialRefKey(item.ref));
                    return (
                      <label key={item.key} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', padding: '8px 10px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-border-light)', background: checked ? 'color-mix(in srgb, var(--color-primary) 10%, var(--color-bg-card))' : 'var(--color-bg-card)' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => onChange((prev) => ({
                            ...prev,
                            allowedCredentialRefs: normalizeAllowedCredentialRefs(
                              e.target.checked
                                ? [...prev.allowedCredentialRefs, item.ref]
                                : prev.allowedCredentialRefs.filter((ref) => buildAllowedCredentialRefKey(ref) !== buildAllowedCredentialRefKey(item.ref)),
                            ),
                          }))}
                          style={{ marginTop: 2 }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ color: 'var(--color-text-primary)', fontSize: 13, fontWeight: 600 }}>{item.label}</div>
                          <div style={{ marginTop: 4, fontSize: 11, color: 'var(--color-text-muted)' }}>
                            {item.siteName} / {item.accountName}
                          </div>
                          <div style={{ marginTop: 2, fontSize: 11, color: 'var(--color-text-muted)' }}>{item.detail}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

            </div>

            {/* Wide screens: the three allow-lists above are AND-ed at request time,
                so the only trustworthy answer to "which models can this key use"
                comes from the router itself (see access-preview endpoint). The
                preview is pinned beside the lists so a tick shows its result
                without scrolling away. */}
            <aside className="downstream-key-access-aside" ref={accessPreviewRef}>
              <section className="downstream-key-access-panel">
                <header className="downstream-key-access-header">
                  <div>
                    <div className="downstream-key-modal-section-title">{tr('可访问模型预览')}</div>
                    <div className="downstream-key-modal-help">{tr('按当前勾选的站点、API Key/令牌、模型白名单与倍率上限，实时计算这个密钥实际能访问哪些模型。')}</div>
                  </div>
                  {accessPreview.loading ? <span className="downstream-key-access-loading">{tr('计算中...')}</span> : null}
                </header>

                {accessPreview.error ? (
                  <div className="downstream-key-access-error">{accessPreview.error}</div>
                ) : null}

                {accessPreview.result ? (
                  <>
                    <div className="downstream-key-access-counts">
                      <strong>{accessPreview.result.summary.reachable}</strong>
                      <span>{tr('可达')}</span>
                      <span className="downstream-key-access-counts-blocked">{accessPreview.result.summary.blocked}</span>
                      <span>{tr('不可达')}</span>
                      {accessPreview.result.summary.truncated ? (
                        <em>{tr('仅评估了前 N 个模型')}</em>
                      ) : null}
                    </div>

                    {accessPreview.result.summary.reasons.length > 0 ? (
                      <div className="downstream-key-access-reasons">
                        {accessPreview.result.summary.reasons.slice(0, 4).map((reason) => (
                          <span key={reason.code}>{tr(reason.label)} ×{reason.count}</span>
                        ))}
                      </div>
                    ) : null}

                    <div className="downstream-key-access-filters" role="group" aria-label={tr('筛选')}>
                      {([
                        ['all', tr('全部'), accessPreview.result.summary.modelsTotal],
                        ['reachable', tr('可达'), accessPreview.result.summary.reachable],
                        ['blocked', tr('不可达'), accessPreview.result.summary.blocked],
                      ] as const).map(([value, label, count]) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={accessPreviewFilter === value}
                          onClick={() => setAccessPreviewFilter(value)}
                        >
                          {label} {count}
                        </button>
                      ))}
                    </div>

                    <div className="toolbar-search">
                      <input
                        value={accessPreviewSearch}
                        onChange={(e) => setAccessPreviewSearch(e.target.value)}
                        placeholder={tr('搜索模型')}
                      />
                    </div>

                    <div className="downstream-key-access-list">
                      {accessPreviewVisible.length === 0 ? (
                        <div className="downstream-key-access-empty">{tr('暂无匹配模型')}</div>
                      ) : accessPreviewVisible.map((entry) => (
                        <div
                          key={entry.model}
                          className={`downstream-key-access-row${entry.reachable ? '' : ' is-blocked'}`}
                        >
                          <span className="downstream-key-access-dot" aria-hidden="true" />
                          <div className="downstream-key-access-body">
                            <div className="downstream-key-access-line">
                              <span className="downstream-key-access-name">{entry.model}</span>
                              {entry.reachable ? (
                                <span className="downstream-key-access-badge">{entry.channels} {tr('个通道')}</span>
                              ) : null}
                            </div>
                            <div className="downstream-key-access-meta">
                              {entry.reachable
                                ? entry.sites.join(' · ')
                                : entry.reasons.map((reason) => `${tr(reason.label)} ×${reason.count}`).join('；')}
                              {entry.reachable && entry.warnings.length > 0 ? (
                                <span className="downstream-key-access-warn">
                                  {tr('当前状态')}：{entry.warnings.map((reason) => `${tr(reason.label)} ×${reason.count}`).join('；')}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      ))}
                      {accessPreviewModels.length > accessPreviewVisible.length ? (
                        <div className="downstream-key-access-empty">{tr('还有更多模型未显示，可用搜索缩小范围')}</div>
                      ) : null}
                    </div>

                    <footer className="downstream-key-access-hint">
                      {tr('冷却、熔断等临时状态只作为提示，不影响可达判定。')}
                    </footer>
                  </>
                ) : null}
              </section>
            </aside>
            </div>
          </div>
        ) : null}
      </div>
      <datalist id="downstream-group-suggestions">
        {groupSuggestions.map((group) => <option key={group} value={group} />)}
      </datalist>
    </CenteredModal>
  );
}
