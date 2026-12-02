import type {
  ProxyLogBillingDetails,
  ProxyLogListItem,
  ProxyLogStatusFilter,
  ProxyLogUsageSource,
  RuntimeSettingsPayload,
} from '../../api.js';
import { tr } from '../../i18n.js';

export type ProxyLogRenderItem = ProxyLogListItem & {
  billingDetails?: ProxyLogBillingDetails;
  username?: string | null;
  tokenId?: number | null;
  tokenName?: string | null;
  tokenGroup?: string | null;
  siteName?: string | null;
  siteUrl?: string | null;
  errorMessage?: string | null;
};

export type ProxyDebugSettingsState = {
  proxyDebugTraceEnabled: boolean;
  proxyDebugCaptureHeaders: boolean;
  proxyDebugCaptureBodies: boolean;
  proxyDebugCaptureStreamChunks: boolean;
  proxyDebugTargetSessionId: string;
  proxyDebugTargetClientKind: string;
  proxyDebugTargetModel: string;
  proxyDebugRetentionHours: number;
  proxyDebugMaxBodyBytes: number;
};

export type StoredDebugPreviewPayload = {
  __metapiTruncated?: boolean;
  preview?: string;
  originalBytes?: number;
  storedBytes?: number;
};

export const PAGE_SIZES = [5, 10, 20, 50, 100];
export const DEFAULT_PAGE_SIZE = 50;
export const TRACE_TABLE_LIMIT = 20;
export const DEBUG_TRACE_PAGE_SIZE = 5;
export const PROXY_LOGS_DEBUG_TRACE_PANEL_STORAGE_KEY =
  'metapi.proxyLogs.debugTracePanelExpanded';
export const DEBUG_REFRESH_INTERVAL_MS = 2000;

export const EMPTY_SUMMARY = {
  totalCount: 0,
  successCount: 0,
  failedCount: 0,
  totalCost: 0,
  totalTokensAll: 0,
};

export const DEFAULT_PROXY_DEBUG_SETTINGS: ProxyDebugSettingsState = {
  proxyDebugTraceEnabled: false,
  proxyDebugCaptureHeaders: true,
  proxyDebugCaptureBodies: false,
  proxyDebugCaptureStreamChunks: false,
  proxyDebugTargetSessionId: '',
  proxyDebugTargetClientKind: '',
  proxyDebugTargetModel: '',
  proxyDebugRetentionHours: 24,
  proxyDebugMaxBodyBytes: 262144,
};

export function formatLatency(ms: number) {
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(ms >= 10000 ? 0 : 1)}s`;
  }
  return `${ms}ms`;
}

export function latencyColor(ms: number) {
  if (ms >= 3000) return 'var(--color-danger)';
  if (ms >= 2000)
    return 'color-mix(in srgb, var(--color-warning) 30%, var(--color-danger))';
  if (ms >= 1500)
    return 'color-mix(in srgb, var(--color-warning) 60%, var(--color-danger))';
  if (ms >= 1000) return 'var(--color-warning)';
  if (ms > 500)
    return 'color-mix(in srgb, var(--color-success) 60%, var(--color-warning))';
  return 'var(--color-success)';
}

export function firstByteColor(ms: number) {
  if (ms >= 3000) return 'var(--color-danger)';
  if (ms >= 1000) return 'var(--color-warning)';
  return 'var(--color-primary)';
}

export function formatTokensPerSecond(tokens: number | null | undefined, latencyMs: number | null | undefined) {
  if (
    tokens == null || !Number.isFinite(tokens) || tokens <= 0 ||
    latencyMs == null || !Number.isFinite(latencyMs) || latencyMs <= 0
  ) {
    return null;
  }
  const tps = tokens / (latencyMs / 1000);
  return `${Math.round(tps)} t/s`;
}

/**
 * Effective input tokens for display. OpenAI-style upstreams report prompt_tokens
 * INCLUDING the cached prefix; Anthropic-style ones report only the non-cached
 * part and carry the rest in cache_read / cache_creation. Without an explicit
 * include flag the list row reads a cache total larger than the prompt as that
 * split form and adds it back.
 */
export function resolveProxyLogInputTokens(log: {
  promptTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheCreationTokens?: number | null;
}): number {
  const prompt = typeof log.promptTokens === 'number' && Number.isFinite(log.promptTokens)
    ? log.promptTokens
    : 0;
  const cacheTotal = (typeof log.cacheReadTokens === 'number' && Number.isFinite(log.cacheReadTokens) ? log.cacheReadTokens : 0)
    + (typeof log.cacheCreationTokens === 'number' && Number.isFinite(log.cacheCreationTokens) ? log.cacheCreationTokens : 0);
  if (cacheTotal <= 0) return prompt;
  return cacheTotal > prompt ? prompt + cacheTotal : prompt;
}

export function formatProxyLogTokenPair(
  inputTokens: number | null | undefined,
  outputTokens: number | null | undefined,
): string {
  const input = typeof inputTokens === 'number' && Number.isFinite(inputTokens) ? inputTokens : null;
  const output = typeof outputTokens === 'number' && Number.isFinite(outputTokens) ? outputTokens : null;
  // A failed call carries no usage at all: show a plain dash pair rather than
  // `0 / --`, which reads like a real (zero-token) request.
  if ((input == null || input <= 0) && (output == null || output <= 0)) return '- / -';
  return `${input == null ? '-' : formatProxyLogTokenValue(input)} / ${output == null ? '-' : formatProxyLogTokenValue(output)}`;
}

// Timing column. Thresholds and colours mirror sub2api's 延迟健康度 so the
// usage log grades a request exactly the same way in both dashboards:
//   sub2api/frontend/src/utils/latencyHealth.ts
//   first token: 10s / 30s / 60s；duration: 60s / 180s / 300s；four colour tiers.

export type ProxyLogTimingVariant = 'good' | 'warn' | 'slow' | 'critical';

export const PROXY_LOG_FIRST_TOKEN_THRESHOLDS_MS = {
  warn: 10_000,
  slow: 30_000,
  critical: 60_000,
} as const;

export const PROXY_LOG_DURATION_THRESHOLDS_MS = {
  warn: 60_000,
  slow: 180_000,
  critical: 300_000,
} as const;

interface ProxyLogTimingThresholds {
  warn: number;
  slow: number;
  critical: number;
}

function classifyProxyLogTiming(
  ms: number,
  thresholds: ProxyLogTimingThresholds,
): ProxyLogTimingVariant {
  if (!Number.isFinite(ms) || ms <= 0) return 'good';
  if (ms >= thresholds.critical) return 'critical';
  if (ms >= thresholds.slow) return 'slow';
  if (ms >= thresholds.warn) return 'warn';
  return 'good';
}

/** sub2api firstTokenSeverity: 首字 10s 内正常、10–30s 偏慢、30–60s 缓慢、60s+ 严重。 */
export function getProxyLogFirstTokenVariant(seconds: number): ProxyLogTimingVariant {
  return classifyProxyLogTiming(seconds * 1000, PROXY_LOG_FIRST_TOKEN_THRESHOLDS_MS);
}

/** sub2api durationSeverity: 总耗时 1min / 3min / 5min 三档。 */
export function getProxyLogTimeVariant(seconds: number): ProxyLogTimingVariant {
  return classifyProxyLogTiming(seconds * 1000, PROXY_LOG_DURATION_THRESHOLDS_MS);
}

/**
 * sub2api grades 耗时 by wall-clock duration only（不按吞吐量折算），
 * 这里保留独立入口，方便调用方语义清晰。
 */
export function getProxyLogResponseTimeVariant(
  seconds: number,
): ProxyLogTimingVariant {
  return getProxyLogTimeVariant(seconds);
}

/** NewAPI formatUseTime: `0.8s` / `12.3s` under a minute, `1m 5s` past it.
 *  MetAPI records first-byte latency in milliseconds, so sub-second values keep
 *  ms precision instead of collapsing to a useless `0.0s`. */
export function formatProxyLogUseTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--';
  if (seconds < 1) return `${Math.round(seconds * 1000)}ms`;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return `${minutes}m ${remainingSeconds.toFixed(0)}s`;
}

export function proxyLogTimingTextColor(variant: ProxyLogTimingVariant): string {
  if (variant === 'good') return 'var(--color-success)';
  if (variant === 'warn') return 'var(--color-warning)';
  if (variant === 'slow') return 'var(--color-caution)';
  return 'var(--color-danger)';
}

/** Softened fills for the full-height timing bar (mirrors the text tiers). */
export function proxyLogTimingBarColor(variant: ProxyLogTimingVariant): string {
  if (variant === 'good') return 'color-mix(in srgb, var(--color-success) 90%, transparent)';
  if (variant === 'warn') return 'color-mix(in srgb, var(--color-warning) 80%, transparent)';
  if (variant === 'slow') return 'color-mix(in srgb, var(--color-caution) 80%, transparent)';
  return 'color-mix(in srgb, var(--color-danger) 80%, transparent)';
}

/**
 * Retry column: a plain number whose colour deepens with the retry count.
 * No badge/icon — a chip changes the glyph size and baseline, which knocks the
 * column out of vertical alignment with the rows that have no retries.
 */
export function proxyLogRetryColor(retryCount: number | null | undefined): string {
  const count = typeof retryCount === 'number' && Number.isFinite(retryCount) ? retryCount : 0;
  if (count <= 0) return 'var(--color-text-secondary)';
  if (count === 1) return 'var(--color-warning)';
  if (count === 2) return 'color-mix(in srgb, var(--color-warning) 45%, var(--color-danger))';
  return 'var(--color-danger)';
}

/**
 * Key chip tinting. Two keys must be visibly different, so the palette walks the
 * whole colour wheel in 15° steps and the hash picks both a hue and a lightness
 * bucket — the previous 12-hue palette put neighbouring names (codex/hermes) 10°
 * apart, which read as the same colour.
 *
 * The tint stays muted: a few percent of the hue over the theme's grey chip base,
 * and the hash is stable, so a key keeps its colour across reloads and pages.
 */
const PROXY_LOG_KEY_HUES = Array.from({ length: 24 }, (_, index) => index * 15);
const PROXY_LOG_KEY_LIGHTNESSES = [46, 52, 58];

/** FNV-1a: near-identical names (codex / hermes) land far apart, unlike hash*31. */
function proxyLogKeyHash(key: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

export function proxyLogKeyHue(key: string): number {
  return PROXY_LOG_KEY_HUES[proxyLogKeyHash(key) % PROXY_LOG_KEY_HUES.length];
}

/** Chip colours for the key column: the grey chip base plus a visible share of the
 *  hashed hue, mixed with the theme variables so both themes stay readable. */
export function proxyLogKeyChipColors(key: string): { background: string; border: string } {
  const hash = proxyLogKeyHash(key);
  const hue = PROXY_LOG_KEY_HUES[hash % PROXY_LOG_KEY_HUES.length];
  const lightness = PROXY_LOG_KEY_LIGHTNESSES[
    Math.floor(hash / PROXY_LOG_KEY_HUES.length) % PROXY_LOG_KEY_LIGHTNESSES.length
  ];
  return {
    background: `color-mix(in srgb, hsl(${hue} 62% ${lightness}%) 20%, var(--color-bg-subtle))`,
    border: `color-mix(in srgb, hsl(${hue} 58% ${lightness}%) 38%, var(--color-border))`,
  };
}

export function formatStreamModeLabel(isStream: boolean | null | undefined) {
  if (isStream == null) return null;
  return isStream ? tr('流式') : tr('非流');
}

/**
 * What a usage-log row actually asked the upstream for, read from the
 * downstream path the proxy recorded on the row.
 *
 * `count_tokens` is the one non-generation endpoint metapi proxies: Claude
 * clients call it before a turn to size the prompt, so its row legitimately has
 * no output tokens, no throughput and no spend. Naming the kind keeps those
 * rows from reading like a chat request whose usage went missing.
 */
export type ProxyLogRequestKind = 'count_tokens';

export function resolveProxyLogRequestKind(
  downstreamPath?: string | null,
): ProxyLogRequestKind | null {
  if (typeof downstreamPath !== 'string') return null;
  const pathname = downstreamPath.trim().toLowerCase().split('?')[0].split('#')[0];
  if (!pathname) return null;
  return pathname.endsWith('/count_tokens') ? 'count_tokens' : null;
}

export function formatFirstByteLabel(ms: number | null | undefined) {
  if (!Number.isFinite(ms) || typeof ms !== 'number' || ms < 0) return null;
  return `首字 ${formatLatency(ms)}`;
}

export function formatCompactNumber(value: number, digits = 6) {
  if (!Number.isFinite(value)) return '0';
  const formatted = value.toFixed(digits).replace(/\.?0+$/, '');
  return formatted || '0';
}

export function formatPerMillionPrice(value: number) {
  return `$${formatCompactNumber(value)} / 1M tokens`;
}

/**
 * One-line billing summary for the collapsed log row.
 *
 * Two bases exist and they must not be mixed up in copy:
 * - `upstream-quota`: the amount IS what the upstream charged (its own usage log
 *   carries a quota). The local price model is a cross-check, not the truth.
 * - `new-api-ratio`: the amount is this instance's estimate from the upstream's
 *   ratio table.
 *
 * sub2api publishes per-token prices with a group multiplier, not new-api
 * ratios, so an estimate computed from the ratio table can be far off; say so
 * instead of letting a reader assume the ratio text is authoritative.
 */
export function formatBillingDetailSummary(log: ProxyLogRenderItem) {
  const detail = log.billingDetails;
  if (!detail) return null;

  const basis = detail.basis ?? 'new-api-ratio';
  const computed = typeof detail.computedTotalCost === 'number'
    ? detail.computedTotalCost
    : detail.breakdown.totalCost;
  const sub2api = detail.platform === 'sub2api';

  if (basis === 'upstream-quota' && detail.quota?.applied) {
    const parts = [`实际扣费 $${detail.quota.amount.toFixed(6)}（站点账本）`];
    if (Math.abs(computed - detail.quota.amount) > 1e-9) {
      parts.push(`本地推演 $${computed.toFixed(6)}`);
    }
    if (sub2api) parts.push(tr('sub2api 按站点单价 × 分组倍率结算'));
    return parts.join('，');
  }

  const ratioText = detail.pricing
    ? `模型倍率 ${formatCompactNumber(detail.pricing.modelRatio)}，输出倍率 ${formatCompactNumber(detail.pricing.completionRatio)}，缓存倍率 ${formatCompactNumber(detail.pricing.cacheRatio)}，缓存创建倍率 ${formatCompactNumber(detail.pricing.cacheCreationRatio)}，分组倍率 ${formatCompactNumber(detail.pricing.groupRatio)}`
    : null;

  // sub2api: absolute per-token prices x group multiplier. There is no ratio
  // table, so show the basis that actually produced the number.
  if (basis === 'sub2api-per-token' && detail.perToken) {
    const t = detail.perToken;
        return `${tr('站点单价')} ${tr('提示')} $${formatCompactNumber(t.inputPerMillion)}/1M × ${tr('分组倍率')} ${formatCompactNumber(t.groupRate)} = $${formatCompactNumber(detail.breakdown.inputPerMillion)}/1M，${tr('补全')} $${formatCompactNumber(t.outputPerMillion)}/1M × ${formatCompactNumber(t.groupRate)} = $${formatCompactNumber(detail.breakdown.outputPerMillion)}/1M${tr('（本地估算）')}`;
  }

    if (!ratioText) return `${tr('本地估算')} $${(detail.computedTotalCost ?? detail.breakdown.totalCost).toFixed(6)}${tr('（实际以站点扣费为准）')}`;
    return `${ratioText}${tr('（本地估算）')}${sub2api ? tr('，sub2api 站点口径不同，仅供参考') : ''}`;
}

/**
 * Rate-vs-ceiling cell for the log list: the multiplier the request's token
 * group actually carries, and the key's configured ceiling, in one glanceable
 * value with a tone so an over-ceiling hop is visible without opening the row.
 */
export function resolveRateCapDisplay(log: ProxyLogRenderItem): {
  label: string;
  tone: 'ok' | 'over' | 'unknown';
} {
  const rate = typeof log.tokenGroupRate === 'number' ? log.tokenGroupRate : null;
  const floor = typeof log.downstreamKeyMinUpstreamRate === 'number' ? log.downstreamKeyMinUpstreamRate : null;
  const cap = typeof log.downstreamKeyMaxUpstreamRate === 'number' ? log.downstreamKeyMaxUpstreamRate : null;
  if (rate === null && floor === null && cap === null) return { label: '--', tone: 'unknown' };
  const rateText = rate === null ? '?' : formatCompactNumber(rate);
  const rangeText = `${floor === null ? '' : `>=${formatCompactNumber(floor)}`}${floor !== null && cap !== null ? ' ' : ''}${cap === null ? '' : `<=${formatCompactNumber(cap)}`}` || tr('不限');
  const outside = rate !== null && ((floor !== null && rate < floor) || (cap !== null && rate > cap));
  const tone = rate === null || (floor === null && cap === null) ? 'unknown' : outside ? 'over' : 'ok';
  return { label: `${rateText} / ${rangeText}`, tone };
}

export function formatProxyLogUsageSource(
  source: ProxyLogUsageSource | undefined,
): string | null {
  if (source === 'upstream') return tr('上游返回');
  if (source === 'self-log') return tr('站点日志回填');
  if (source === 'unknown') return tr('未知');
  return null;
}

export function formatProxyLogTokenValue(
  value: number | null | undefined,
): string {
  return typeof value === 'number' ? value.toLocaleString() : '--';
}

export function renderDownstreamKeySummary(log: ProxyLogRenderItem) {
  const parts = [
    log.downstreamKeyName ? `密钥: ${log.downstreamKeyName}` : null,
    log.downstreamKeyGroupName ? `主分组: ${log.downstreamKeyGroupName}` : null,
    Array.isArray(log.downstreamKeyTags) && log.downstreamKeyTags.length > 0
      ? `标签: ${log.downstreamKeyTags.join(' / ')}`
      : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join('，') : null;
}

export function buildBillingProcessLines(log: ProxyLogRenderItem) {
  const detail = log.billingDetails;
  if (!detail) return [];
  if (detail.usage.totalTokens <= 0) return [];

  // Upstream-quota basis: the charge came from the site's own ledger. Show that
  // first, then the local estimate as a clearly-labelled cross-check — printing
  // the ratio arithmetic as "how it was billed" is what misled operators.
  if (detail.basis === 'upstream-quota' && detail.quota?.applied) {
    const actual = detail.quota.amount;
    const computed = typeof detail.computedTotalCost === 'number'
      ? detail.computedTotalCost
      : detail.breakdown.totalCost;
    const unitPrice = (actual / Math.max(1, detail.usage.totalTokens)) * 1_000_000;
    const lines = [
      `站点实收：$${actual.toFixed(6)}（来自站点用量日志，已按站点分组倍率结算）`,
      `折算单价：约 $${formatCompactNumber(unitPrice)} / 1M tokens（按本次实际 tokens）`,
    ];
    if (Math.abs(computed - actual) > 1e-9) {
      lines.push(
        detail.platform === 'sub2api'
          ? `本地推演：$${computed.toFixed(6)}（sub2api 按站点单价 × 分组倍率计价，本地倍率表口径不同，仅供参考）`
          : `本地推演：$${computed.toFixed(6)}（仅供参考，实际以站点扣费为准）`,
      );
    }
    return lines;
  }

  // sub2api native basis: prices are absolute per token, the discount is the
  // group multiplier. Print exactly that, so the arithmetic matches the charge,
  // and list the token classes actually billed — a mismatch with the site's
  // ledger almost always comes from which class the tokens were charged in.
  if (detail.basis === 'sub2api-per-token' && detail.perToken) {
    const t = detail.perToken;
    const perMillion = (value: number) => formatCompactNumber(value);
    const lines = [
      `计价口径：sub2api 站点单价 × 分组倍率（${perMillion(t.groupRate)}）`,
      `提示 $${perMillion(t.inputPerMillion)} / 1M × ${perMillion(t.groupRate)} = $${perMillion(detail.breakdown.inputPerMillion)} / 1M`,
      `补全 $${perMillion(t.outputPerMillion)} / 1M × ${perMillion(t.groupRate)} = $${perMillion(detail.breakdown.outputPerMillion)} / 1M`,
    ];
    if (detail.usage.cacheReadTokens > 0) {
      lines.push(`缓存读取 $${perMillion(t.cacheReadPerMillion)} / 1M × ${perMillion(t.groupRate)} = $${perMillion(detail.breakdown.cacheReadPerMillion)} / 1M`);
    }
    lines.push(
      `计费 tokens：提示 ${detail.usage.billablePromptTokens.toLocaleString()}（其中缓存命中 ${detail.usage.cacheReadTokens.toLocaleString()}、缓存写入 ${detail.usage.cacheCreationTokens.toLocaleString()}）/ 补全 ${detail.usage.completionTokens.toLocaleString()}`,
      `提示 ${detail.usage.billablePromptTokens.toLocaleString()} tokens / 1M tokens * $${perMillion(detail.breakdown.inputPerMillion)}`
        + ` + 补全 ${detail.usage.completionTokens.toLocaleString()} tokens / 1M tokens * $${perMillion(detail.breakdown.outputPerMillion)}`
        + ` = $${detail.breakdown.totalCost.toFixed(6)}`,
      tr('本地估算，实际以站点扣费为准'),
    );
    return lines;
  }

  const lines = [
    `提示价格：${formatPerMillionPrice(detail.breakdown.inputPerMillion)}`,
    `补全价格：${formatPerMillionPrice(detail.breakdown.outputPerMillion)}`,
  ];

  if (detail.usage.cacheReadTokens > 0) {
    lines.push(
      `缓存价格：${formatPerMillionPrice(detail.breakdown.cacheReadPerMillion)} (缓存倍率: ${detail.pricing ? formatCompactNumber(detail.pricing.cacheRatio) : '-'})`,
    );
  }

  if (detail.usage.cacheCreationTokens > 0) {
    lines.push(
      `缓存创建价格：${formatPerMillionPrice(detail.breakdown.cacheCreationPerMillion)} (缓存创建倍率: ${detail.pricing ? formatCompactNumber(detail.pricing.cacheCreationRatio) : '-'})`,
    );
  }

  const parts = [
    `提示 ${detail.usage.billablePromptTokens.toLocaleString()} tokens / 1M tokens * $${formatCompactNumber(detail.breakdown.inputPerMillion)}`,
  ];

  if (detail.usage.cacheReadTokens > 0) {
    parts.push(
      `缓存 ${detail.usage.cacheReadTokens.toLocaleString()} tokens / 1M tokens * $${formatCompactNumber(detail.breakdown.cacheReadPerMillion)}`,
    );
  }

  if (detail.usage.cacheCreationTokens > 0) {
    parts.push(
      `缓存创建 ${detail.usage.cacheCreationTokens.toLocaleString()} tokens / 1M tokens * $${formatCompactNumber(detail.breakdown.cacheCreationPerMillion)}`,
    );
  }

  parts.push(
    `补全 ${detail.usage.completionTokens.toLocaleString()} tokens / 1M tokens * $${formatCompactNumber(detail.breakdown.outputPerMillion)} = $${detail.breakdown.totalCost.toFixed(6)}`,
  );
  lines.push(parts.join(' + '));
  lines.push(
    detail.platform === 'sub2api'
      ? tr('本地估算：sub2api 站点按站点单价 × 分组倍率计费，上表为本地倍率推演，实际以站点扣费为准')
      : tr('本地估算，实际以站点扣费为准'),
  );

  return lines;
}

function padDateTimeSegment(value: number) {
  return String(value).padStart(2, '0');
}

export function formatDateTimeInputValue(value: Date) {
  return `${value.getFullYear()}-${padDateTimeSegment(value.getMonth() + 1)}-${padDateTimeSegment(value.getDate())}T${padDateTimeSegment(value.getHours())}:${padDateTimeSegment(value.getMinutes())}`;
}

export function normalizeRoutePage(raw: string | null): number {
  const parsed = Number.parseInt(raw || '', 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 1;
  return parsed;
}

export function normalizeRoutePageSize(
  raw: string | null,
  fallback: number = DEFAULT_PAGE_SIZE,
): number {
  const parsed = Number.parseInt(raw || '', 10);
  if (PAGE_SIZES.includes(parsed)) return parsed;
  return PAGE_SIZES.includes(fallback) ? fallback : DEFAULT_PAGE_SIZE;
}

export function normalizeRouteStatus(raw: string | null): ProxyLogStatusFilter {
  if (raw === 'success' || raw === 'failed') return raw;
  return 'all';
}

export function normalizeRouteSearch(raw: string | null): string {
  return (raw || '').trim();
}

export function normalizeRouteSiteId(raw: string | null): number | null {
  const parsed = Number.parseInt(raw || '', 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

export function normalizeRouteDateTimeInput(raw: string | null): string {
  const text = (raw || '').trim();
  if (!text) return '';
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return '';
  return formatDateTimeInputValue(parsed);
}

function normalizeRouteModel(raw: string | null): string {
  if (!raw) return '';
  return raw.trim();
}

export function readProxyLogsRouteState(
  search: string,
  pageSizeFallback?: number,
) {
  const params = new URLSearchParams(search);
  return {
    page: normalizeRoutePage(params.get('page')),
    pageSize: normalizeRoutePageSize(params.get('pageSize'), pageSizeFallback),
    status: normalizeRouteStatus(params.get('status')),
    search: normalizeRouteSearch(params.get('q')),
    downstreamKeyId: normalizeRouteSiteId(params.get('downstreamKeyId')),
    siteId: normalizeRouteSiteId(params.get('siteId')),
    model: normalizeRouteModel(params.get('model')),
    brand: normalizeRouteSearch(params.get('brand')),
    from: normalizeRouteDateTimeInput(params.get('from')),
    to: normalizeRouteDateTimeInput(params.get('to')),
  };
}

export function buildProxyLogsRouteSearch(input: {
  page: number;
  pageSize: number;
  status: ProxyLogStatusFilter;
  search: string;
  downstreamKeyId: number | null;
  siteId: number | null;
  model: string;
  brand?: string;
  from: string;
  to: string;
  /** Page size that is implied by the user's stored preference and therefore
   * omitted from the URL. Defaults to DEFAULT_PAGE_SIZE. */
  pageSizeDefault?: number;
}) {
  const params = new URLSearchParams();
  if (input.page > 1) params.set('page', String(input.page));
  if (input.pageSize !== (input.pageSizeDefault ?? DEFAULT_PAGE_SIZE))
    params.set('pageSize', String(input.pageSize));
  if (input.status !== 'all') params.set('status', input.status);
  if (input.search.trim()) params.set('q', input.search.trim());
  if (input.downstreamKeyId) params.set('downstreamKeyId', String(input.downstreamKeyId));
  if (input.siteId) params.set('siteId', String(input.siteId));
  if (input.model.trim()) params.set('model', input.model.trim());
  if (input.brand?.trim()) params.set('brand', input.brand.trim());
  if (input.from.trim()) params.set('from', input.from.trim());
  if (input.to.trim()) params.set('to', input.to.trim());
  const next = params.toString();
  return next ? `?${next}` : '';
}

const PROXY_LOG_CLIENT_FAMILY_LABELS: Record<string, string> = {
  codex: 'Codex',
  claude_code: 'Claude Code',
  gemini_cli: 'Gemini CLI',
  generic: tr('通用'),
};

export function formatProxyLogClientFamilyLabel(
  clientFamily?: string | null,
  options?: { includeGeneric?: boolean },
) {
  const normalized =
    typeof clientFamily === 'string' ? clientFamily.trim().toLowerCase() : '';
  if (!normalized) return null;
  if (!options?.includeGeneric && normalized === 'generic') return null;
  return PROXY_LOG_CLIENT_FAMILY_LABELS[normalized] || clientFamily || null;
}

/**
 * The client is often just the downstream User-Agent (the fallback detection
 * stores it verbatim), which can run to 80+ characters. Keep the cell readable
 * and expose the full value as a tooltip.
 */
export function truncateProxyLogClientName(value: string, maxLength = 44): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength - 1).trimEnd()}…`;
}

export function resolveProxyLogClientDisplay(
  log: Pick<
    ProxyLogRenderItem,
    'clientFamily' | 'clientAppName' | 'clientConfidence'
  >,
  options?: { includeGeneric?: boolean },
) {
  const familyLabel = formatProxyLogClientFamilyLabel(
    log.clientFamily,
    options,
  );
  const appName =
    typeof log.clientAppName === 'string' ? log.clientAppName.trim() : '';
  if (appName) {
    const normalizedFamily = typeof log.clientFamily === 'string'
      ? log.clientFamily.trim().toLowerCase()
      : '';
    return {
      primary: truncateProxyLogClientName(appName),
      // A recognised client app already says more than the "generic" family
      // bucket, so don't repeat it underneath.
      secondary: familyLabel && normalizedFamily !== 'generic' ? familyLabel : null,
      fullName: appName,
      heuristic: log.clientConfidence === 'heuristic',
    };
  }
  return {
    primary: familyLabel,
    secondary: null,
    fullName: null,
    heuristic: false,
  };
}

export function toApiTimeBoundary(value: string): string | undefined {
  const text = value.trim();
  if (!text) return undefined;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
}

export function normalizeProxyDebugSettings(value: any): ProxyDebugSettingsState {
  return {
    proxyDebugTraceEnabled: !!value?.proxyDebugTraceEnabled,
    proxyDebugCaptureHeaders: value?.proxyDebugCaptureHeaders !== false,
    proxyDebugCaptureBodies: !!value?.proxyDebugCaptureBodies,
    proxyDebugCaptureStreamChunks: !!value?.proxyDebugCaptureStreamChunks,
    proxyDebugTargetSessionId: String(value?.proxyDebugTargetSessionId || ''),
    proxyDebugTargetClientKind: String(value?.proxyDebugTargetClientKind || ''),
    proxyDebugTargetModel: String(value?.proxyDebugTargetModel || ''),
    proxyDebugRetentionHours: Number(value?.proxyDebugRetentionHours || 24),
    proxyDebugMaxBodyBytes: Number(value?.proxyDebugMaxBodyBytes || 262144),
  };
}

export function buildProxyDebugSettingsPayload(
  settings: ProxyDebugSettingsState,
): RuntimeSettingsPayload {
  return {
    proxyDebugTraceEnabled: settings.proxyDebugTraceEnabled,
    proxyDebugCaptureHeaders: settings.proxyDebugCaptureHeaders,
    proxyDebugCaptureBodies: settings.proxyDebugCaptureBodies,
    proxyDebugCaptureStreamChunks: settings.proxyDebugCaptureStreamChunks,
    proxyDebugTargetSessionId: settings.proxyDebugTargetSessionId.trim(),
    proxyDebugTargetClientKind: settings.proxyDebugTargetClientKind.trim(),
    proxyDebugTargetModel: settings.proxyDebugTargetModel.trim(),
    proxyDebugRetentionHours: Math.max(
      1,
      Math.trunc(Number(settings.proxyDebugRetentionHours || 24)),
    ),
    proxyDebugMaxBodyBytes: Math.max(
      1024,
      Math.trunc(Number(settings.proxyDebugMaxBodyBytes || 262144)),
    ),
  };
}

export function formatProxyDebugCaptureSummary(settings: ProxyDebugSettingsState) {
  const parts = [tr('路由决策')];
  if (settings.proxyDebugCaptureHeaders) parts.push(tr('请求/响应头'));
  if (settings.proxyDebugCaptureBodies) parts.push(tr('请求/响应体'));
  if (settings.proxyDebugCaptureStreamChunks) parts.push(tr('流式分片'));
  return parts.join('、');
}

export function formatProxyDebugTargetSummary(settings: ProxyDebugSettingsState) {
  const parts = [
    settings.proxyDebugTargetSessionId
      ? `Session ${settings.proxyDebugTargetSessionId}`
      : null,
    settings.proxyDebugTargetClientKind
      ? `客户端 ${settings.proxyDebugTargetClientKind}`
      : null,
    settings.proxyDebugTargetModel
      ? `模型 ${settings.proxyDebugTargetModel}`
      : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join('，') : tr('不过滤，记录所有命中的新请求');
}

export function stringifyStoredDebugValue(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function parseStoredDebugPreview(value: unknown): {
  raw: string | null;
  displayText: string;
  truncated: boolean;
  note: string | null;
} {
  const raw = stringifyStoredDebugValue(value);
  if (!raw) {
    return {
      raw: null,
      displayText: '-',
      truncated: false,
      note: null,
    };
  }

  try {
    const parsed = JSON.parse(raw) as StoredDebugPreviewPayload | string;
    if (typeof parsed === 'string') {
      return {
        raw,
        displayText: parsed || '-',
        truncated: false,
        note: null,
      };
    }

    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.__metapiTruncated &&
      typeof parsed.preview === 'string'
    ) {
      const originalBytes = Number(parsed.originalBytes || 0);
      const storedBytes = Number(parsed.storedBytes || 0);
      return {
        raw,
        displayText: parsed.preview || '-',
        truncated: true,
        note:
          originalBytes > 0 && storedBytes > 0
            ? `内容已截断展示，原始 ${originalBytes} bytes，当前保留 ${storedBytes} bytes。复制按钮会复制当前数据库里保存的内容。`
            : tr('内容已截断展示。复制按钮会复制当前数据库里保存的内容。'),
      };
    }
  } catch {
    // Fall through to display the saved raw value directly.
  }

  return {
    raw,
    displayText: raw,
    truncated: false,
    note: null,
  };
}

export function readStoredDebugTracePanelExpanded(): boolean {
  try {
    const stored = globalThis.localStorage?.getItem(
      PROXY_LOGS_DEBUG_TRACE_PANEL_STORAGE_KEY,
    );
    if (stored == null) return true;
    return stored !== 'false';
  } catch {
    return true;
  }
}

export function persistDebugTracePanelExpanded(expanded: boolean) {
  try {
    globalThis.localStorage?.setItem(
      PROXY_LOGS_DEBUG_TRACE_PANEL_STORAGE_KEY,
      expanded ? 'true' : 'false',
    );
  } catch {
    // Ignore storage write failures and keep UI responsive.
  }
}
