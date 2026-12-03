import { clearAuthSession, getAuthToken } from './authSession.js';
import type {
  AccountBatchPayload,
  AccountCreatePayload,
  AccountUpdatePayload,
} from '../server/contracts/accountsRoutePayloads.js';
import type { EventsListResponse } from './eventsTypes.js';
import type {
  AccountTokenBatchPayload,
  AccountTokenCreatePayload,
  AccountTokenUpdatePayload,
} from '../server/contracts/accountTokensRoutePayloads.js';
import type {
  SiteBatchPayload,
  SiteCreatePayload,
  SiteUpdatePayload,
} from '../server/contracts/siteRoutePayloads.js';
import type {
  TokenRouteCreatePayload,
  TokenRouteUpdatePayload,
  RouteChannelCreatePayload,
  RouteChannelUpdatePayload,
} from '../server/contracts/tokenRoutePayloads.js';
import type {
  DownstreamApiKeyPayload,
} from '../server/contracts/downstreamApiKeyRoutePayloads.js';
import type {
  BackupImportPayload,
} from '../server/contracts/settingsRoutePayloads.js';
import { tr } from './i18n.js';
import type { UsageCollectionConfig, UsageOverview } from '../server/shared/upstreamUsage.js';
import type { IntelligenceSettings, IntelligenceTarget, IntelligenceKeyPolicy, IntelligenceLog } from '../server/contracts/intelligenceProbe.js';
import type {
  ProfitDbConfigView,
  ProfitDbFields,
  ProfitDbTestResult,
  ProfitDimensions,
  ProfitExclusion,
  ProfitExclusionWorkspace,
  ProfitMode,
  ProfitOverview,
} from '../server/shared/profit.js';

type BufferLike = {
  from(data: ArrayBuffer): { toString(encoding: 'base64'): string };
};

const nodeBuffer = (globalThis as typeof globalThis & { Buffer?: BufferLike })
  .Buffer;

type RequestOptions = RequestInit & {
  timeoutMs?: number;
};

function requireAuthToken(): string {
  const token = getAuthToken(localStorage);
  if (!token) {
    const hadToken = !!localStorage.getItem('auth_token');
    clearAuthSession(localStorage);
    if (
      hadToken &&
      typeof window !== 'undefined' &&
      typeof window.location?.reload === 'function'
    ) {
      window.location.reload();
    }
    throw new Error('Session expired');
  }
  return token;
}

async function extractResponseErrorMessage(res: Response): Promise<string> {
  let message = `HTTP ${res.status}`;
  try {
    const text = await res.text();
    if (text) {
      try {
        const json = JSON.parse(text);
        if (json?.message && typeof json.message === 'string') {
          message = json.message;
        } else if (json?.error && typeof json.error === 'string') {
          message = json.error;
        } else if (
          json?.error?.message &&
          typeof json.error.message === 'string'
        ) {
          message = json.error.message;
        } else {
          message = `${message}: ${text.slice(0, 120)}`;
        }
      } catch {
        message = `${message}: ${text.slice(0, 120)}`;
      }
    }
  } catch {}
  return message;
}

function parseContentDispositionFilename(
  headerValue: string | null,
): string | null {
  if (!headerValue) return null;
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(headerValue);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const quotedMatch = /filename="([^"]+)"/i.exec(headerValue);
  if (quotedMatch?.[1]) return quotedMatch[1];
  const bareMatch = /filename=([^;]+)/i.exec(headerValue);
  return bareMatch?.[1]?.trim() || null;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  if (nodeBuffer) {
    return nodeBuffer.from(buffer).toString('base64');
  }

  let binary = '';
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

export async function fetchAuthenticatedResponse(
  url: string,
  options: RequestOptions = {},
): Promise<Response> {
  const {
    timeoutMs = 30_000,
    signal: externalSignal,
    ...fetchOptions
  } = options;
  const controller = new AbortController();
  let timeoutHandle: ReturnType<typeof setTimeout> | null = timeoutMs > 0
    ? setTimeout(() => {
        controller.abort();
      }, timeoutMs)
    : null;
  let cleanupExternalSignal = () => {};

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      const abortHandler = () => controller.abort();
      externalSignal.addEventListener('abort', abortHandler, { once: true });
      cleanupExternalSignal = () =>
        externalSignal.removeEventListener('abort', abortHandler);
    }
  }

  const token = requireAuthToken();
  const headers = new Headers(fetchOptions.headers ?? {});
  headers.set('Authorization', `Bearer ${token}`);
  headers.set('Cache-Control', 'no-cache');
  headers.set('Pragma', 'no-cache');
  if (fetchOptions.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  try {
    const res = await fetch(url, {
      ...fetchOptions,
      cache: 'no-store',
      signal: controller.signal,
      headers,
    });
    // Only 401 means the admin session itself is invalid. 403 has other
    // meanings (tunnel access denied, IP not allowed, insufficient
    // permission) and must NOT clear the session or force a reload —
    // that would log the admin out on every denied request.
    if (res.status === 401) {
      const hadToken = !!getAuthToken(localStorage);
      clearAuthSession(localStorage);
      if (
        hadToken &&
        typeof window !== 'undefined' &&
        typeof window.location?.reload === 'function'
      ) {
        window.location.reload();
      }
      throw new Error('Session expired');
    }
    return res;
  } catch (error: any) {
    if (error?.name === 'AbortError') {
      if (externalSignal?.aborted) throw error;
      throw new Error(
        `请求超时（${Math.max(1, Math.round(timeoutMs / 1000))}s）`,
      );
    }
    throw error;
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
      timeoutHandle = null;
    }
    cleanupExternalSignal();
  }
}

async function request<T = any>(
  url: string,
  options: RequestOptions = {},
): Promise<T> {
  const res = await fetchAuthenticatedResponse(url, options);
  if (!res.ok) {
    throw new Error(await extractResponseErrorMessage(res));
  }
  return res.json() as Promise<T>;
}

function buildQueryString(
  params?: Record<string, string | number | boolean | null | undefined>,
) {
  if (!params) return '';
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    searchParams.set(key, String(value));
  }
  const serialized = searchParams.toString();
  return serialized ? `?${serialized}` : '';
}

type TestChatRequestPayload = {
  model: string;
  messages: Array<{ role: string; content: string }>;
  targetFormat?: 'openai' | 'claude' | 'responses' | 'gemini';
  stream?: boolean;
  forcedChannelId?: number | null;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  seed?: number;
};

export type ProxyTestMethod = 'POST' | 'GET' | 'DELETE';
export type ProxyTestRequestKind = 'json' | 'multipart' | 'empty';

export type ProxyTestMultipartFile = {
  field: string;
  name: string;
  mimeType: string;
  dataUrl: string;
};

export type ProxyTestRequestEnvelope = {
  method: ProxyTestMethod;
  path: string;
  requestKind: ProxyTestRequestKind;
  stream?: boolean;
  jobMode?: boolean;
  rawMode?: boolean;
  forcedChannelId?: number | null;
  jsonBody?: unknown;
  rawJsonText?: string;
  multipartFields?: Record<string, string>;
  multipartFiles?: ProxyTestMultipartFile[];
};

const DEFAULT_PROXY_TEST_TIMEOUT_MS = 30_000;
const LONG_RUNNING_PROXY_TEST_TIMEOUT_MS = 150_000;

function resolveProxyTestTimeoutMs(data: ProxyTestRequestEnvelope) {
  if (data.jobMode) return LONG_RUNNING_PROXY_TEST_TIMEOUT_MS;
  if (data.path === '/v1/images/generations')
    return LONG_RUNNING_PROXY_TEST_TIMEOUT_MS;
  if (data.path === '/v1/images/edits')
    return LONG_RUNNING_PROXY_TEST_TIMEOUT_MS;
  if (data.path === '/v1/videos' && data.method === 'POST')
    return LONG_RUNNING_PROXY_TEST_TIMEOUT_MS;
  return DEFAULT_PROXY_TEST_TIMEOUT_MS;
}

function proxyTestRequest(data: ProxyTestRequestEnvelope) {
  return request('/api/test/proxy', {
    method: 'POST',
    body: JSON.stringify(data),
    timeoutMs: resolveProxyTestTimeoutMs(data),
  });
}

async function proxyTestStreamRequest(
  data: ProxyTestRequestEnvelope,
  signal?: AbortSignal,
) {
  return fetchAuthenticatedResponse('/api/test/proxy/stream', {
    method: 'POST',
    signal,
    body: JSON.stringify(data),
    timeoutMs: resolveProxyTestTimeoutMs(data),
  });
}

export type RuntimeRoutingWeightsPayload = {
  baseWeightFactor?: number;
  valueScoreFactor?: number;
  costWeight?: number;
  balanceWeight?: number;
  usageWeight?: number;
};

export type RuntimeSettingsPayload = {
  payloadRules?: Record<string, unknown> | null;
  sensitiveWordDetectionEnabled?: boolean;
  antiProbeMinTextLength?: number;
  codexUpstreamWebsocketEnabled?: boolean;
  streamIncludeUsageEnabled?: boolean;
  contextAwareRouting?: 'off' | 'exclude_known' | 'strict';
  contextRoutingMarginPct?: number;
  contextRoutingDefaultOutputTokens?: number;
  responsesCompactFallbackToResponsesEnabled?: boolean;
  disableCrossProtocolFallback?: boolean;
  proxySessionChannelConcurrencyLimit?: number;
  proxySessionChannelQueueWaitMs?: number;
  proxyDebugTraceEnabled?: boolean;
  proxyDebugCaptureHeaders?: boolean;
  proxyDebugCaptureBodies?: boolean;
  proxyDebugCaptureStreamChunks?: boolean;
  proxyDebugTargetSessionId?: string;
  proxyDebugTargetClientKind?: string;
  proxyDebugTargetModel?: string;
  proxyDebugRetentionHours?: number;
  proxyDebugMaxBodyBytes?: number;
  checkinCron?: string;
  checkinScheduleMode?: 'cron' | 'interval';
  checkinIntervalHours?: number;
  turnstileSolverEnabled?: boolean;
  turnstileSolverBaseUrl?: string;
  /** Only a newly typed key is sent; GET runtime settings exposes a mask. */
  turnstileSolverApiKey?: string;
  turnstileSolverTimeoutSeconds?: number;
  balanceRefreshCron?: string;
  logCleanupCron?: string;
  logCleanupUsageLogsEnabled?: boolean;
  logCleanupProgramLogsEnabled?: boolean;
  logCleanupRetentionDays?: number;
  webhookUrl?: string;
  /** Only a newly typed secret is sent; GET runtime settings exposes a mask. */
  webhookSecret?: string;
  webhookEnabled?: boolean;
  notifyChannels?: Array<{
    id: string;
    url: string;
    secret?: string;
    enabled?: boolean;
    label?: string;
    kind?: 'dingtalk' | 'feishu' | 'wecom' | 'custom';
  }>;
  serverChanEnabled?: boolean;
  serverChanKey?: string;
  telegramEnabled?: boolean;
  telegramApiBaseUrl?: string;
  telegramBotToken?: string;
  telegramChatId?: string;
  telegramMessageThreadId?: string;
  smtpEnabled?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  smtpPass?: string;
  smtpFrom?: string;
  smtpTo?: string;
  notifyCooldownSec?: number;
  adminIpAllowlist?: string[] | string;
  routingFallbackUnitCost?: number;
  proxyFirstByteTimeoutSec?: number;
  proxyFirstByteWindowFloorSec?: number;
  proxyRouteProbeRate?: number;
  proxyConcurrencySpreadEnabled?: boolean;
  tokenRouterFailureCooldownMaxSec?: number;
  routeProbabilityFloor?: number;
  routeQuotaExhaustionExclude?: boolean;
  routingWeights?: RuntimeRoutingWeightsPayload;
  defaultRoutingStrategy?: string;
  proxyErrorKeywords?: string[] | string;
  proxyEmptyContentFailEnabled?: boolean;
};

export type ProxyLogStatusFilter = 'all' | 'success' | 'failed';
export type ProxyLogClientConfidence = 'exact' | 'heuristic' | 'user_agent' | 'unknown' | null;
export type ProxyLogUsageSource = 'upstream' | 'self-log' | 'unknown' | null;

export type ProxyLogBillingBasis = 'new-api-ratio' | 'sub2api-per-token' | 'upstream-quota';

export type ProxyLogBillingDetails = {
  /** Absent on rows written before the basis was recorded: treat as 'new-api-ratio'. */
  basis?: ProxyLogBillingBasis;
  /** How `computedTotalCost` was derived. */
  estimateBasis?: 'new-api-ratio' | 'sub2api-per-token';
  /** Site platform that served the request ('sub2api' bills from its own ledger). */
  platform?: string;
  /** What this instance's price model computed, even when a quota overrode it. */
  computedTotalCost?: number;
  /** The upstream's own charge, when its usage log reported one. */
  quota?: { amount: number; applied: boolean };
  /** sub2api per-token prices (1x) and the group multiplier applied to them. */
  perToken?: {
    inputPerMillion: number;
    outputPerMillion: number;
    cacheReadPerMillion: number;
    cacheCreationPerMillion: number;
    groupRate: number;
    source: 'catalog';
  };
  /**
   * The token group's upstream multiplier as resolved while billing, with the
   * metadata source it came from. Fallback for the log's rate column when the
   * live lookup cannot reach upstream metadata any more (both sources are 5-10
   * minute in-memory caches, so that is the normal state for older rows).
   */
  tokenGroupRate?: {
    rate: number;
    source: 'pricing' | 'catalog';
    groupKey: string;
  };
  quotaType: number;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cacheReadTokens: number;
    cacheCreationTokens: number;
    billablePromptTokens: number;
    promptTokensIncludeCache: boolean | null;
  };
  /** Absent for sub2api rows, which have no ratio table at all. */
  pricing?: {
    modelRatio: number;
    completionRatio: number;
    cacheRatio: number;
    cacheCreationRatio: number;
    groupRatio: number;
  };
  breakdown: {
    inputPerMillion: number;
    outputPerMillion: number;
    cacheReadPerMillion: number;
    cacheCreationPerMillion: number;
    inputCost: number;
    outputCost: number;
    cacheReadCost: number;
    cacheCreationCost: number;
    totalCost: number;
  };
} | null;

export type ProxyLogListItem = {
  id: number;
  createdAt: string;
  modelRequested: string;
  modelActual: string;
  /** The model the upstream itself reported in its response body (what actually answered). */
  responseModel?: string | null;
  status: string;
  latencyMs: number;
  isStream?: boolean | null;
  firstByteLatencyMs?: number | null;
  totalTokens: number | null;
  retryCount: number;
  accountId?: number | null;
  siteId?: number | null;
  username?: string | null;
  siteName?: string | null;
  siteUrl?: string | null;
  errorMessage?: string | null;
  downstreamKeyId?: number | null;
  downstreamKeyName?: string | null;
  downstreamKeyGroupName?: string | null;
  /** The key's configured upstream rate floor (`min_upstream_rate`), null = none. */
  downstreamKeyMinUpstreamRate?: number | null;
  /** The key's configured upstream rate ceiling (`max_upstream_rate`), null = none. */
  downstreamKeyMaxUpstreamRate?: number | null;
  /**
   * The token group's multiplier this request was billed at. Persisted per row,
   * because upstream reprices groups over time — a request made at 0.01x must
   * keep saying 0.01x after the group moves to 0.20x.
   */
  tokenGroupRate?: number | null;
  /**
   * Where `tokenGroupRate` came from: the value recorded with this request
   * (`log`), or a live metadata lookup for rows that recorded nothing
   * (`pricing` rate table / `catalog` group list).
   */
  tokenGroupRateSource?: 'pricing' | 'catalog' | 'log' | null;
  tokenGroup?: string | null;
  downstreamKeyTags?: string[];
  clientFamily?: string | null;
  clientAppId?: string | null;
  clientAppName?: string | null;
  clientConfidence?: ProxyLogClientConfidence;
  usageSource?: ProxyLogUsageSource;
  promptTokens?: number | null;
  completionTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheCreationTokens?: number | null;
  /** Effort the client asked for: chat `reasoning_effort` / responses
   *  `reasoning.effort`. Display-only. */
  reasoningEffort?: string | null;
  estimatedCost?: number | null;
  requestTraceId?: string | null;
};

export type ProxyLogDetail = ProxyLogListItem & {
  routeId?: number | null;
  channelId?: number | null;
  httpStatus?: number | null;
  billingDetails?: ProxyLogBillingDetails;
};

export type ProxyLogsSummary = {
  totalCount: number;
  successCount: number;
  failedCount: number;
  totalCost: number;
  totalTokensAll: number;
};

export type ProxyLogsQuery = {
  brand?: string;
  limit?: number;
  offset?: number;
  status?: ProxyLogStatusFilter;
  search?: string;
  downstreamKeyId?: number;
  model?: string;
  siteId?: number;
  from?: string;
  to?: string;
};

export type ProxyLogClientOption = {
  value: string;
  label: string;
};

export type ProxyLogsResponse = {
  items: ProxyLogListItem[];
  total: number;
  page: number;
  pageSize: number;
  clientOptions: ProxyLogClientOption[];
  summary: ProxyLogsSummary;
};

export type ProxyDebugTraceListItem = {
  id: number;
  createdAt: string;
  downstreamPath: string;
  clientKind?: string | null;
  sessionId?: string | null;
  requestedModel?: string | null;
  selectedChannelId?: number | null;
  finalStatus?: string | null;
  finalHttpStatus?: number | null;
  finalUpstreamPath?: string | null;
};

export type ProxyDebugTraceDetail = {
  trace: {
    id: number;
    createdAt?: string | null;
    updatedAt?: string | null;
    downstreamPath?: string | null;
    clientKind?: string | null;
    sessionId?: string | null;
    traceHint?: string | null;
    requestedModel?: string | null;
    stickySessionKey?: string | null;
    stickyHitChannelId?: number | null;
    selectedChannelId?: number | null;
    selectedRouteId?: number | null;
    selectedAccountId?: number | null;
    selectedSiteId?: number | null;
    selectedSitePlatform?: string | null;
    endpointCandidatesJson?: string | null;
    endpointRuntimeStateJson?: string | null;
    decisionSummaryJson?: string | null;
    requestHeadersJson?: string | null;
    requestBodyJson?: string | null;
    finalStatus?: string | null;
    finalHttpStatus?: number | null;
    finalUpstreamPath?: string | null;
    finalResponseHeadersJson?: string | null;
    finalResponseBodyJson?: string | null;
  };
  attempts: Array<{
    id: number;
    attemptIndex: number;
    endpoint: string;
    requestPath: string;
    targetUrl: string;
    runtimeExecutor?: string | null;
    requestHeadersJson?: string | null;
    requestBodyJson?: string | null;
    responseStatus?: number | null;
    responseHeadersJson?: string | null;
    responseBodyJson?: string | null;
    rawErrorText?: string | null;
    recoverApplied?: boolean | null;
    downgradeDecision?: boolean | null;
    downgradeReason?: string | null;
    memoryWriteJson?: string | null;
    createdAt?: string | null;
  }>;
};

export type ProxyDebugTracesResponse = {
  items: ProxyDebugTraceListItem[];
};

export type DownstreamApiKeyTrendBucket = {
  startUtc: string | null;
  totalRequests: number;
  successRequests: number;
  failedRequests: number;
  successRate: number | null;
  totalTokens: number;
  totalCost: number;
};

export type DownstreamAccessPreviewReason = {
  code: string;
  label: string;
  count: number;
};

export type DownstreamAccessPreviewModel = {
  model: string;
  reachable: boolean;
  channels: number;
  sites: string[];
  credentials: string[];
  reasons: DownstreamAccessPreviewReason[];
  warnings: DownstreamAccessPreviewReason[];
};

export type DownstreamAccessPreviewResponse = {
  success: boolean;
  summary: {
    modelsTotal: number;
    reachable: number;
    blocked: number;
    truncated: boolean;
    reasons: DownstreamAccessPreviewReason[];
  };
  models: DownstreamAccessPreviewModel[];
};

export type DownstreamApiKeyTrendResponse = {
  success: boolean;
  range: '24h' | '7d' | 'all';
  item: {
    id: number;
    name: string;
  };
  bucketSeconds: number;
  timeZone?: string | null;
  buckets: DownstreamApiKeyTrendBucket[];
};

export const api = {
  getIntelligenceOverview: () => request<{ settings: IntelligenceSettings; sites: Array<{ id: number; name: string }>; targets: IntelligenceTarget[] }>('/api/intelligence-probe'),
  saveIntelligenceSettings: (settings: IntelligenceSettings) => request('/api/intelligence-probe/settings', { method: 'PUT', body: JSON.stringify(settings) }),
  saveIntelligenceKey: (id: string, policy: IntelligenceKeyPolicy) => request(`/api/intelligence-probe/keys/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(policy) }),
  runIntelligenceTests: (keyIds?: string[]) => request<{ queued: number; skipped: number }>('/api/intelligence-probe/run', { method: 'POST', body: JSON.stringify({ keyIds }) }),
  cancelIntelligenceTests: () => request('/api/intelligence-probe/cancel', { method: 'POST' }),
  getIntelligenceLogs: (params: { page: number; pageSize: number; siteId?: number; keyId?: string; status?: string }) =>
    request<{ items: IntelligenceLog[]; total: number }>(`/api/intelligence-probe/logs${buildQueryString(params)}`),
  getIntelligenceLog: (id: string) => request<IntelligenceLog & { html: string | null; resultJson: string | null }>(`/api/intelligence-probe/logs/${encodeURIComponent(id)}`),
  getConsumption: () => request('/api/consumption') as Promise<UsageOverview>,
  getConsumptionSettings: () => request('/api/consumption/settings') as Promise<UsageCollectionConfig>,
  saveConsumptionSettings: (settings: UsageCollectionConfig) => request('/api/consumption/settings', { method: 'PUT', body: JSON.stringify(settings) }) as Promise<UsageCollectionConfig>,
  syncConsumption: (input: { siteId?: number; start?: string; end?: string; resume?: boolean } = {}) => request('/api/consumption/sync', { method: 'POST', body: JSON.stringify(input) }) as Promise<{ queued: number }>,
  // Profit workspace: upstream (metapi sites) vs downstream (one shared platform).
  getProfitOverview: (input: { mode: ProfitMode; day?: string; groupIds?: number[]; exclusions?: ProfitExclusion[] }) => {
    const params = new URLSearchParams({ mode: input.mode });
    if (input.day) params.set('day', input.day);
    if (input.groupIds?.length) params.set('groupIds', input.groupIds.join(','));
    if (input.exclusions !== undefined) {
      params.set('excludePairs', input.exclusions.map((pair) => `${pair.groupId}:${pair.userId}`).join(','));
    }
    return request(`/api/profit/overview?${params.toString()}`) as Promise<ProfitOverview>;
  },
  getProfitArchives: (page = 1, month = '') => request<{
    items: import('../server/shared/profit.js').ProfitArchiveSummary[]; total: number; page: number; pageSize: number;
  }>(`/api/profit/archives${buildQueryString({ page, month })}`),
  getProfitArchive: (day: string) => request<ProfitOverview>(`/api/profit/archives/${encodeURIComponent(day)}`),
  archiveProfitReport: (input: { day: string; revision: string; groupIds: number[]; exclusions: ProfitExclusion[]; note: string }) =>
    request<ProfitOverview>('/api/profit/archives', { method: 'POST', body: JSON.stringify(input) }),
  getProfitDimensions: (search = '') => {
    const params = new URLSearchParams();
    if (search) params.set('search', search);
    const suffix = params.toString();
    return request(`/api/profit/dimensions${suffix ? `?${suffix}` : ''}`) as Promise<ProfitDimensions & { status: string; detail?: string }>;
  },
  getProfitScope: () => request('/api/profit/scope') as Promise<{ groupIds: number[]; exclusions: ProfitExclusion[]; excludedGroupIds: number[] }>,
  saveProfitScope: (scope: { groupIds: number[]; exclusions: ProfitExclusion[] }) => request('/api/profit/scope', { method: 'PUT', body: JSON.stringify(scope) }) as Promise<{ groupIds: number[]; exclusions: ProfitExclusion[]; excludedGroupIds: number[] }>,
  getProfitExclusions: (search = '') => {
    const params = new URLSearchParams();
    if (search) params.set('search', search);
    const suffix = params.toString();
    return request(`/api/profit/exclusions${suffix ? `?${suffix}` : ''}`) as Promise<ProfitExclusionWorkspace>;
  },
  saveProfitExclusions: (exclusions: ProfitExclusion[], excludedGroupIds?: number[]) =>
    request('/api/profit/exclusions', { method: 'PUT', body: JSON.stringify({ exclusions, excludedGroupIds }) }) as Promise<{ groupIds: number[]; exclusions: ProfitExclusion[]; excludedGroupIds: number[] }>,
  getProfitDbConfig: () => request('/api/profit/db-config') as Promise<ProfitDbConfigView>,
  saveProfitDbConfig: (fields: ProfitDbFields) => request('/api/profit/db-config', { method: 'PUT', body: JSON.stringify(fields) }) as Promise<ProfitDbConfigView>,
  clearProfitDbConfig: () => request('/api/profit/db-config', { method: 'DELETE' }) as Promise<ProfitDbConfigView>,
  testProfitDbConfig: (fields?: ProfitDbFields) => request('/api/profit/db-config/test', { method: 'POST', body: JSON.stringify(fields ?? {}) }) as Promise<ProfitDbTestResult>,
  // Sites
  getSites: () => request('/api/sites'),
  getSite: (id: number) => request(`/api/sites/${id}`),
  addSite: (data: SiteCreatePayload) =>
    request('/api/sites', { method: 'POST', body: JSON.stringify(data) }),
  updateSite: (id: number, data: SiteUpdatePayload) =>
    request(`/api/sites/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteSite: (id: number) => request(`/api/sites/${id}`, { method: 'DELETE' }),
  batchUpdateSites: (data: SiteBatchPayload) =>
    request('/api/sites/batch', { method: 'POST', body: JSON.stringify(data) }),
  detectSite: (url: string, proxyUrl?: string) =>
    request('/api/sites/detect', {
      method: 'POST',
      body: JSON.stringify(
        proxyUrl && proxyUrl.trim() ? { url, proxyUrl: proxyUrl.trim() } : { url },
      ),
    }),
  // Per-key disabled models: only this account's rows are replaced.
  updateAccountDisabledModels: (
    accountId: number,
    models: string[],
    newModelPolicy?: 'auto' | 'disable',
    tokenId = 0,
  ) =>
    request(`/api/accounts/${accountId}/models/disabled`, {
      method: 'PUT',
      body: JSON.stringify({ models, newModelPolicy, tokenId }),
    }),
  getSiteAvailableModels: (siteId: number) =>
    request(`/api/sites/${siteId}/available-models`),
  probeSiteNow: (siteId: number, options?: { scope?: 'single' | 'all'; modelName?: string; latencyThresholdMs?: number; force?: boolean }) =>
    request(`/api/sites/${siteId}/probe-now`, {
      method: 'POST',
      body: JSON.stringify(options || {}),
      timeoutMs: options?.scope === 'all' || options?.modelName ? 120_000 : 30_000,
    }),

  // Accounts
  getAccounts: async (params?: { includeOauth?: boolean }) => {
    const result = await request<any>(`/api/accounts${buildQueryString(params)}`);
    return Array.isArray(result?.accounts) ? result.accounts : result;
  },
  getAccountsSnapshot: (options?: { refresh?: boolean }) =>
    request(
      `/api/accounts${buildQueryString(options?.refresh ? { refresh: 1 } : undefined)}`,
      { cache: 'no-store' },
    ) as Promise<{
      generatedAt: string;
      accounts: any[];
      sites: any[];
    }>,
  addAccount: (data: AccountCreatePayload) =>
    request('/api/accounts', { method: 'POST', body: JSON.stringify(data) }),
  loginAccount: (data: {
    siteId: number;
    username: string;
    password: string;
  }) =>
    request('/api/accounts/login', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  verifyToken: (data: {
    siteId: number;
    accessToken: string;
    platformUserId?: number;
    credentialMode?: 'auto' | 'session' | 'apikey';
  }) =>
    request('/api/accounts/verify-token', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  rebindAccountSession: (
    id: number,
    data: {
      accessToken: string;
      platformUserId?: number;
      refreshToken?: string;
      tokenExpiresAt?: number;
    },
  ) =>
    request(`/api/accounts/${id}/rebind-session`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateAccount: (id: number, data: AccountUpdatePayload) =>
    request(`/api/accounts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteAccount: (id: number) =>
    request(`/api/accounts/${id}`, { method: 'DELETE' }),
  batchUpdateAccounts: (data: AccountBatchPayload) =>
    request('/api/accounts/batch', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  refreshBalance: (id: number) =>
    request(`/api/accounts/${id}/balance`, { method: 'POST' }),
  getAccountModels: (id: number, tokenId = 0) => request(`/api/accounts/${id}/models?tokenId=${tokenId}`),
  setAccountModelDisabled: (accountId: number, tokenId: number, modelName: string, disabled: boolean) =>
    request(`/api/accounts/${accountId}/models/disabled`, {
      method: 'PATCH', body: JSON.stringify({ tokenId, modelName, disabled }),
    }),
  addAccountAvailableModels: (accountId: number, models: string[]) =>
    request(`/api/accounts/${accountId}/models/manual`, {
      method: 'POST',
      body: JSON.stringify({ models }),
    }),
  removeAccountManualModels: (accountId: number, models: string[]) =>
    request(`/api/accounts/${accountId}/models/manual`, {
      method: 'DELETE',
      body: JSON.stringify({ models }),
    }),
  refreshAccountHealth: (data?: { accountId?: number; wait?: boolean }) =>
    request('/api/accounts/health/refresh', {
      method: 'POST',
      body: JSON.stringify(data || {}),
      timeoutMs: data?.wait ? 150_000 : 30_000,
    }),

  // Account tokens
  getAccountTokens: (accountId?: number, options?: { refreshGroups?: boolean }) => {
    const params = new URLSearchParams();
    if (accountId) params.set('accountId', String(accountId));
    // Group names and multipliers are upstream-owned: `refreshGroups` forces a
    // read past the server-side catalog cache when the user asks for it.
    if (options?.refreshGroups) params.set('refreshGroups', '1');
    const query = params.toString();
    return request(`/api/account-tokens${query ? `?${query}` : ''}`, { cache: 'no-store' });
  },
  addAccountToken: (data: AccountTokenCreatePayload) =>
    request('/api/account-tokens', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateAccountToken: (id: number, data: AccountTokenUpdatePayload) =>
    request(`/api/account-tokens/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteAccountToken: (id: number) =>
    request(`/api/account-tokens/${id}`, { method: 'DELETE' }),
  batchUpdateAccountTokens: (data: AccountTokenBatchPayload) =>
    request('/api/account-tokens/batch', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getAccountTokenGroups: (accountId: number) =>
    request(`/api/account-tokens/groups/${accountId}`),
  setDefaultAccountToken: (id: number) =>
    request(`/api/account-tokens/${id}/default`, { method: 'POST' }),
  getAccountTokenValue: (id: number) =>
    request(`/api/account-tokens/${id}/value`),
  syncAccountTokens: (accountId: number) =>
    request(`/api/account-tokens/sync/${accountId}`, {
      method: 'POST',
      timeoutMs: 45_000,
    }),
  syncAllAccountTokens: (wait = false) =>
    request('/api/account-tokens/sync-all', {
      method: 'POST',
      body: JSON.stringify(wait ? { wait: true } : {}),
      timeoutMs: wait ? 150_000 : 30_000,
    }),

  // Check-in
  triggerCheckinAll: () => request('/api/checkin/trigger', { method: 'POST' }),
  triggerCheckin: (id: number) =>
    request(`/api/checkin/trigger/${id}`, { method: 'POST' }),
  getCheckinLogs: (params?: string) =>
    request(`/api/checkin/logs${params ? '?' + params : ''}`),
  updateCheckinSchedule: (cron: string) =>
    request('/api/checkin/schedule', {
      method: 'PUT',
      body: JSON.stringify({ cron }),
    }),

  // Routes
  getRoutes: () => request('/api/routes'),
  getRoutesLite: (availableOnly = false) => request(`/api/routes/lite${availableOnly ? '?availableOnly=1' : ''}`),
  getRoutesSummary: () => request('/api/routes/summary'),
  getRouteChannels: (routeId: number) =>
    request(`/api/routes/${routeId}/channels`),
  batchAddChannels: (
    routeId: number,
    channels: Array<{
      accountId: number;
      tokenId?: number;
      sourceModel?: string;
    }>,
  ) =>
    request(`/api/routes/${routeId}/channels/batch`, {
      method: 'POST',
      body: JSON.stringify({ channels }),
    }),
  addRoute: (data: TokenRouteCreatePayload) =>
    request('/api/routes', { method: 'POST', body: JSON.stringify(data) }),
  updateRoute: (id: number, data: TokenRouteUpdatePayload) =>
    request(`/api/routes/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteRoute: (id: number) =>
    request(`/api/routes/${id}`, { method: 'DELETE' }),
  clearRouteCooldown: (id: number) =>
    request(`/api/routes/${id}/cooldown/clear`, { method: 'POST' }),
  clearRouteCooldownBatch: (ids: number[]) =>
    request('/api/routes/cooldown/clear-batch', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),
  batchUpdateRoutes: (data: { ids: number[]; action: 'enable' | 'disable' }) =>
    request('/api/routes/batch', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  addChannel: (routeId: number, data: RouteChannelCreatePayload) =>
    request(`/api/routes/${routeId}/channels`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateChannel: (id: number, data: RouteChannelUpdatePayload) =>
    request(`/api/channels/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  batchUpdateChannels: (updates: Array<{ id: number; priority: number }>) =>
    request('/api/channels/batch', {
      method: 'PUT',
      body: JSON.stringify({ updates }),
    }),
  deleteChannel: (id: number) =>
    request(`/api/channels/${id}`, { method: 'DELETE' }),
  resetChannel: (id: number) =>
    request(`/api/channels/${id}/reset`, { method: 'POST' }),
  rebuildRoutes: (refreshModels = true, wait = false) =>
    request('/api/routes/rebuild', {
      method: 'POST',
      body: JSON.stringify({ refreshModels, ...(wait ? { wait: true } : {}) }),
      timeoutMs: wait ? 150_000 : 30_000,
    }),
  refreshRouteDecisionSnapshots: () =>
    request('/api/routes/decision/refresh', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  getRouteDecision: (model: string) =>
    request(`/api/routes/decision?model=${encodeURIComponent(model)}`),
  getRecentRouteSelections: (limit = 20) =>
    request(`/api/routes/selections/recent?limit=${encodeURIComponent(String(limit))}`),
  getRouteDecisionsBatch: (
    models: string[],
    options?: { refreshPricingCatalog?: boolean; persistSnapshots?: boolean },
  ) =>
    request('/api/routes/decision/batch', {
      method: 'POST',
      body: JSON.stringify({
        models,
        ...(options?.refreshPricingCatalog
          ? { refreshPricingCatalog: true }
          : {}),
        ...(options?.persistSnapshots ? { persistSnapshots: true } : {}),
      }),
    }),
  getRouteDecisionsByRouteBatch: (
    items: Array<{ routeId: number; model: string }>,
    options?: { refreshPricingCatalog?: boolean; persistSnapshots?: boolean },
  ) =>
    request('/api/routes/decision/by-route/batch', {
      method: 'POST',
      body: JSON.stringify({
        items,
        ...(options?.refreshPricingCatalog
          ? { refreshPricingCatalog: true }
          : {}),
        ...(options?.persistSnapshots ? { persistSnapshots: true } : {}),
      }),
    }),
  getRouteWideDecisionsBatch: (
    routeIds: number[],
    options?: { refreshPricingCatalog?: boolean; persistSnapshots?: boolean },
  ) =>
    request('/api/routes/decision/route-wide/batch', {
      method: 'POST',
      body: JSON.stringify({
        routeIds,
        ...(options?.refreshPricingCatalog
          ? { refreshPricingCatalog: true }
          : {}),
        ...(options?.persistSnapshots ? { persistSnapshots: true } : {}),
      }),
    }),

  // Stats
  getDashboard: () => request('/api/stats/dashboard'),
  getDashboardSnapshot: (options?: { refresh?: boolean }) =>
    request(
      `/api/stats/dashboard${buildQueryString({
        view: 'summary',
        ...(options?.refresh ? { refresh: 1 } : {}),
      })}`,
    ),
  getDashboardInsights: (options?: { refresh?: boolean }) =>
    request(
      `/api/stats/dashboard${buildQueryString({
        view: 'insights',
        ...(options?.refresh ? { refresh: 1 } : {}),
      })}`,
    ),
  getProxyLogs: (params?: ProxyLogsQuery) =>
    request(
      `/api/stats/proxy-logs${buildQueryString(params)}`,
    ) as Promise<ProxyLogsResponse>,
  getProxyLogsQuery: (params?: ProxyLogsQuery, signal?: AbortSignal) =>
    request(
      `/api/stats/proxy-logs${buildQueryString({
        ...params,
        view: 'query',
      })}`,
      { signal },
    ) as Promise<{
      items: ProxyLogsResponse['items'];
      total: number;
      page: number;
      pageSize: number;
    }>,
  getProxyLogsMeta: (
    params?: Omit<ProxyLogsQuery, 'limit' | 'offset'> & {
      refresh?: number | boolean;
    },
    signal?: AbortSignal,
  ) => {
    const refresh =
      params?.refresh === true
        ? 1
        : typeof params?.refresh === 'number'
          ? params.refresh
          : undefined;
    const queryParams = {
      ...params,
      view: 'meta',
      ...(refresh !== undefined ? { refresh } : {}),
    } as Record<string, string | number | boolean | null | undefined>;
    if (refresh === undefined) delete queryParams.refresh;
    return request(
      `/api/stats/proxy-logs${buildQueryString(queryParams)}`,
      { signal },
    ) as Promise<{
      clientOptions: ProxyLogsResponse['clientOptions'];
      downstreamKeys: Array<{ id: number; name: string; groupName?: string | null }>;
      summary: ProxyLogsResponse['summary'];
      sites: Array<{ id: number; name: string; status?: string | null }>;
      models: string[];
      brands: Array<{ value: string; label: string }>;
    }>;
  },
  getProxyLogDetail: (id: number) =>
    request(`/api/stats/proxy-logs/${id}`) as Promise<ProxyLogDetail>,
  getProbeLogs: (params?: string) =>
    request(`/api/probe-logs${params ? `?${params}` : ''}`) as Promise<{
      logs: any[];
      total: number;
      limit: number;
      offset: number;
    }>,
  getModelProbePlan: () => request('/api/models/probe-plan') as Promise<{
    intervals: number[];
    firstVerification: {
      settings: {
        enabled: boolean; batchSize: number; hourlyLimit: number; dailyCostLimitUsd: number;
        concurrency: number; mediaHourlyLimit: number; groupIntervalSeconds: number;
      };
      budget: {
        hourlyUsed: number; mediaHourlyUsed: number; dailyCostUsd: number; unknownCostCount: number;
        pauseReason: string | null; running: boolean;
        lastBatch: { finishedAt: string; probed: number; supported: number; notConfirmed: number } | null;
      };
    };
    models: Array<{
      modelName: string;
      type: 'text' | 'image' | 'embedding' | 'rerank' | 'audio' | 'video' | 'other';
      tab: 'probeable' | 'manual-disabled' | 'policy-disabled';
      recentCalls: number;
      intervalHours: number;
      automaticIntervalHours: number;
      overridden: boolean;
      pendingVerificationCount: number;
      keyResults: Array<{
        keyId: number | null;
        keyName: string;
        keyGroup: string | null;
        accountId: number;
        accountName: string | null;
        siteId: number;
        siteName: string;
        platform: string;
        available: boolean | null;
        connectivity: boolean | null;
        availabilityLatencyMs: number | null;
        availabilityCheckedAt: string | null;
        routeState: 'manual-disabled' | 'policy-disabled' | 'probe-disabled' | 'pending-verification' | 'available' | 'unavailable' | 'unknown';
        recentCalls: number;
        lastProbe: {
          status: string;
          latencyMs: number | null;
          tokensUsed: number | null;
          estimatedCost: number | null;
          errorMessage: string | null;
          questionCategory: string;
          createdAt: string | null;
        } | null;
      }>;
      manualExcludedKeys: Array<{
        keyId: number | null;
        keyName: string;
        keyGroup: string | null;
        accountId: number;
        accountName: string | null;
        siteId: number;
        siteName: string;
        platform: string;
        available: boolean | null;
        connectivity: boolean | null;
        availabilityLatencyMs: number | null;
        availabilityCheckedAt: string | null;
        routeState: 'manual-disabled';
        recentCalls: number;
        lastProbe: {
          status: string;
          latencyMs: number | null;
          tokensUsed: number | null;
          estimatedCost: number | null;
          errorMessage: string | null;
          questionCategory: string;
          createdAt: string | null;
        } | null;
      }>;
      policyExcludedKeys: Array<{
        keyId: number | null;
        keyName: string;
        keyGroup: string | null;
        accountId: number;
        accountName: string | null;
        siteId: number;
        siteName: string;
        platform: string;
        available: boolean | null;
        connectivity: boolean | null;
        availabilityLatencyMs: number | null;
        availabilityCheckedAt: string | null;
        routeState: 'policy-disabled';
        recentCalls: number;
        lastProbe: {
          status: string;
          latencyMs: number | null;
          tokensUsed: number | null;
          estimatedCost: number | null;
          errorMessage: string | null;
          questionCategory: string;
          createdAt: string | null;
        } | null;
      }>;
    }>;
  }>,
  setModelProbeInterval: (modelName: string, intervalHours: number | null) =>
    request('/api/models/probe-plan', {
      method: 'PUT',
      body: JSON.stringify({ modelName, intervalHours }),
    }),
  runFirstVerification: (modelName?: string) => request('/api/models/probe-plan/first-verification', {
    method: 'POST',
    body: JSON.stringify(modelName ? { modelName } : {}),
  }),
  saveFirstVerificationSettings: (settings: {
    enabled: boolean; batchSize: number; hourlyLimit: number; dailyCostLimitUsd: number;
    concurrency: number; mediaHourlyLimit: number; groupIntervalSeconds: number;
  }) => request('/api/models/probe-plan/first-verification', { method: 'PUT', body: JSON.stringify(settings) }),
  /** Probe runs (batches): one row per `run_id` with counts and spend. */
  getProbeLogRuns: (params?: string) =>
    request(`/api/probe-logs/runs${params ? `?${params}` : ''}`) as Promise<{
      runs: Array<{
        runId: string;
        siteId: number;
        siteName: string | null;
        probed: number;
        success: number;
        failed: number;
        timeout: number;
        modelCount: number;
        tokenCount: number;
        accountCount: number;
        totalCost: number;
        totalTokens: number;
        startedAt: string;
        finishedAt: string;
      }>;
      limit: number;
      offset: number;
    }>,
  getProbeLogStats: (params?: string) =>
    request(`/api/probe-logs/stats${params ? `?${params}` : ''}`) as Promise<{
      total: number;
      success: number;
      failed: number;
      timeout: number;
      avgLatencyMs: number;
      totalTokens: number;
      /** USD spent by probing in the window (every probe is a billed call). */
      totalCost?: number;
    }>,
  getProbeLogFilters: () =>
    request('/api/probe-logs/filters') as Promise<{
      sites: { id: number; name: string }[];
      accounts: { id: number; username: string }[];
      tokens: { id: number; name: string; group: string | null; accountId: number | null }[];
      models: string[];
    }>,
  getDesktopInfo: () =>
    request('/api/desktop/info') as Promise<{
      baseUrl: string;
      port: number;
      host: string;
      desktop: boolean;
    }>,
  getProxyDebugTraces: (params?: { limit?: number }, signal?: AbortSignal) =>
    request(
      `/api/stats/proxy-debug/traces${buildQueryString(params)}`,
      { signal },
    ) as Promise<ProxyDebugTracesResponse>,
  getProxyDebugTraceDetail: (id: number) =>
    request(
      `/api/stats/proxy-debug/traces/${id}`,
    ) as Promise<ProxyDebugTraceDetail>,
  clearProxyDebugTraces: () =>
    request('/api/stats/proxy-debug/traces', {
      method: 'DELETE',
    }) as Promise<{ ok: boolean; deletedTraces: number; deletedAttempts: number }>,
  checkModels: (accountId: number) =>
    request(`/api/models/check/${accountId}`, { method: 'POST' }),
  getSiteDistribution: () => request('/api/stats/site-distribution'),
  getSiteTrend: (days = 7) => request(`/api/stats/site-trend?days=${days}`),
  getSiteSnapshot: async (days = 7, options?: { refresh?: boolean }) => {
    const query = buildQueryString({
      days,
      ...(options?.refresh ? { refresh: 1 } : {}),
    });
    const [distribution, sites] = await Promise.all([
      request<{ distribution: any[] }>(`/api/stats/site-distribution${query}`),
      request<any[]>('/api/sites'),
    ]);
    return {
      generatedAt: new Date().toISOString(),
      distribution: Array.isArray(distribution?.distribution)
        ? distribution.distribution
        : [],
      sites: Array.isArray(sites) ? sites : [],
    };
  },
  getModelBySite: (siteId?: number, days = 7) =>
    request(
      `/api/stats/model-by-site?${siteId ? `siteId=${siteId}&` : ''}days=${days}`,
    ),

  // Search
  search: (query: string) =>
    request('/api/search', {
      method: 'POST',
      body: JSON.stringify({ query, limit: 20 }),
    }),

  // Events
  getEvents: (params?: string) =>
    request<EventsListResponse>(`/api/events${params ? '?' + params : ''}`),
  getEventCount: () => request('/api/events/count'),
  markEventRead: (id: number) =>
    request(`/api/events/${id}/read`, { method: 'POST' }),
  markAllEventsRead: () => request('/api/events/read-all', { method: 'POST' }),
  clearEvents: () => request('/api/events', { method: 'DELETE' }),
  getSiteAnnouncements: (params?: string) =>
    request(`/api/site-announcements${params ? '?' + params : ''}`),
  markSiteAnnouncementRead: (id: number) =>
    request(`/api/site-announcements/${id}/read`, { method: 'POST' }),
  markAllSiteAnnouncementsRead: () =>
    request('/api/site-announcements/read-all', { method: 'POST' }),
  clearSiteAnnouncements: () =>
    request('/api/site-announcements', { method: 'DELETE' }),
  syncSiteAnnouncements: (payload?: { siteId?: number }) =>
    request('/api/site-announcements/sync', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),
  getTasks: (limit = 50) =>
    request(
      `/api/tasks?limit=${Math.max(1, Math.min(200, Math.trunc(limit)))}`,
    ),
  getTask: (id: string) => request(`/api/tasks/${encodeURIComponent(id)}`),

  // Auth management
  getAuthInfo: () => request('/api/settings/auth/info'),
  changeAuthToken: (oldToken: string, newToken: string) =>
    request('/api/settings/auth/change', {
      method: 'POST',
      body: JSON.stringify({ oldToken, newToken }),
    }),
  getRuntimeSettings: () => request('/api/settings/runtime'),
  getTunnelStatus: () => request('/api/tunnel/status'),
  enableTunnel: () =>
    request('/api/tunnel/enable', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  disableTunnel: () =>
    request('/api/tunnel/disable', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  setTunnelDashboardAccess: (dashboardAccess: boolean) =>
    request('/api/tunnel/dashboard-access', {
      method: 'PUT',
      body: JSON.stringify({ dashboardAccess }),
    }),
  updateRuntimeSettings: (data: RuntimeSettingsPayload) =>
    request('/api/settings/runtime', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  getProfile: () => request('/api/settings/profile'),
  updateProfile: (data: { name: string }) =>
    request('/api/settings/profile', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  getUpdateCenterStatus: () => request('/api/update-center/status'),
  checkUpdateCenter: () =>
    request('/api/update-center/check', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  getUpdateCenterOta: () => request('/api/update-center/ota'),
  applyUpdateCenterOta: (version: string) =>
    request('/api/update-center/apply', {
      method: 'POST',
      body: JSON.stringify({ version }),
    }),
  rollbackUpdateCenterOta: () =>
    request('/api/update-center/rollback', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getRuntimeDatabaseConfig: () => request('/api/settings/database/runtime'),
  updateRuntimeDatabaseConfig: (data: {
    dialect: 'sqlite' | 'mysql' | 'postgres';
    connectionString: string;
    ssl?: boolean;
  }) =>
    request('/api/settings/database/runtime', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  testExternalDatabaseConnection: (data: {
    dialect: 'sqlite' | 'mysql' | 'postgres';
    connectionString: string;
    ssl?: boolean;
  }) =>
    request('/api/settings/database/test-connection', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  migrateExternalDatabase: (data: {
    dialect: 'sqlite' | 'mysql' | 'postgres';
    connectionString: string;
    overwrite?: boolean;
    ssl?: boolean;
  }) =>
    request('/api/settings/database/migrate', {
      method: 'POST',
      body: JSON.stringify(data),
      timeoutMs: 120_000,
    }),
  getDownstreamApiKeys: () => request('/api/downstream-keys'),
  /**
   * Read-only: evaluate a *draft* policy and report which models the key could
   * reach, with per-model blocking reasons. Same normalizer as the save path.
   */
  previewDownstreamKeyAccess: (data: {
    supportedModels?: string[];
    modelMappings?: Array<{ from: string; to: string }>;
    allowedRouteIds?: number[];
    siteWeightMultipliers?: Record<string, number>;
    allowedSiteIds?: number[];
    allowedCredentialRefs?: Array<Record<string, unknown>>;
    minUpstreamRate?: number | string | null;
    maxUpstreamRate?: number | string | null;
    models?: string[];
    limit?: number;
  }) =>
    request<DownstreamAccessPreviewResponse>('/api/downstream-keys/access-preview', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  createDownstreamApiKey: (data: DownstreamApiKeyPayload) =>
    request('/api/downstream-keys', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateDownstreamApiKey: (id: number, data: DownstreamApiKeyPayload) =>
    request(`/api/downstream-keys/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  deleteDownstreamApiKey: (id: number) =>
    request(`/api/downstream-keys/${id}`, {
      method: 'DELETE',
    }),
  batchDownstreamApiKeys: (data: {
    ids: number[];
    action: 'enable' | 'disable' | 'delete' | 'resetUsage' | 'updateMetadata';
    groupOperation?: 'keep' | 'set' | 'clear';
    groupName?: string;
    tagOperation?: 'keep' | 'append';
    tags?: string[];
  }) =>
    request('/api/downstream-keys/batch', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  resetDownstreamApiKeyUsage: (id: number) =>
    request(`/api/downstream-keys/${id}/reset-usage`, {
      method: 'POST',
    }),
  getDownstreamApiKeysSummary: (params?: {
    range?: '24h' | '7d' | 'all';
    status?: 'all' | 'enabled' | 'disabled';
    search?: string;
  }) => request(`/api/downstream-keys/summary${buildQueryString(params)}`),
  getDownstreamApiKeyOverview: (id: number) =>
    request(`/api/downstream-keys/${id}/overview`),
  getDownstreamApiKeyTrend: (
    id: number,
    params?: { range?: '24h' | '7d' | 'all'; timeZone?: string },
  ) =>
    request<DownstreamApiKeyTrendResponse>(
      `/api/downstream-keys/${id}/trend${buildQueryString(params)}`,
    ),
  exportBackup: (type: 'all' | 'accounts' | 'preferences' = 'all') =>
    request(`/api/settings/backup/export?type=${encodeURIComponent(type)}`),
  importBackup: (data: BackupImportPayload) =>
    request('/api/settings/backup/import', {
      method: 'POST',
      body: JSON.stringify({ data }),
    }),
  getBackupWebdavConfig: () => request('/api/settings/backup/webdav'),
  saveBackupWebdavConfig: (data: {
    enabled: boolean;
    fileUrl: string;
    username: string;
    password?: string;
    clearPassword?: boolean;
    exportType: 'all' | 'accounts' | 'preferences';
    autoSyncEnabled: boolean;
    autoSyncCron: string;
  }) =>
    request('/api/settings/backup/webdav', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  exportBackupToWebdav: (type?: 'all' | 'accounts' | 'preferences') =>
    request('/api/settings/backup/webdav/export', {
      method: 'POST',
      body: JSON.stringify(type ? { type } : {}),
      timeoutMs: 60_000,
    }),
  importBackupFromWebdav: () =>
    request('/api/settings/backup/webdav/import', {
      method: 'POST',
      body: JSON.stringify({}),
      timeoutMs: 60_000,
    }),
  clearRuntimeCache: () =>
    request('/api/settings/maintenance/clear-cache', {
      method: 'POST',
      body: JSON.stringify({ confirm: true }),
    }),
  clearUsageData: () =>
    request('/api/settings/maintenance/clear-usage', {
      method: 'POST',
      body: JSON.stringify({ confirm: true }),
    }),
  factoryReset: () =>
    request('/api/settings/maintenance/factory-reset', {
      method: 'POST',
      body: JSON.stringify({ confirm: true }),
    }),
  testNotification: () =>
    request('/api/settings/notify/test', { method: 'POST' }),

  // Models marketplace
  getModelsMarketplace: (options?: {
    refresh?: boolean;
    includePricing?: boolean;
  }) => {
    const params = new URLSearchParams();
    if (options?.refresh) params.set('refresh', '1');
    if (options?.includePricing) params.set('includePricing', '1');
    const query = params.toString();
    return request(`/api/models/marketplace${query ? `?${query}` : ''}`, {
      timeoutMs: options?.refresh ? 45_000 : 15_000,
      cache: 'no-store',
    });
  },
  getModelTokenCandidates: () => request('/api/models/token-candidates'),
  probeModelOne: (
    modelName: string,
    options?: { siteId?: number | null; accountId?: number | null },
  ) =>
    request('/api/models/probe-one', {
      method: 'POST',
      body: JSON.stringify({
        model: modelName,
        ...(options?.siteId ? { siteId: options.siteId } : {}),
        ...(options?.accountId ? { accountId: options.accountId } : {}),
      }),
      timeoutMs: 120_000,
    }),

  /**
   * Streaming model probe via SSE. Calls onResult for each account as it
   * finishes, then onDone with the aggregate. Returns a cleanup function to
   * abort the stream.
   */
  probeModelOneStream: (
    modelName: string,
    options: { siteId?: number | null; accountId?: number | null } | undefined,
    callbacks: {
      onResult?: (row: any) => void;
      onDone?: (result: any) => void;
      onError?: (error: Error) => void;
    },
  ): (() => void) => {
    const controller = new AbortController();
    let currentEvent = '';
    (async () => {
      try {
        const response = await fetch('/api/models/probe-one/stream', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            Authorization: `Bearer ${requireAuthToken()}`,
          },
          body: JSON.stringify({
            model: modelName,
            ...(options?.siteId ? { siteId: options.siteId } : {}),
            ...(options?.accountId ? { accountId: options.accountId } : {}),
          }),
          signal: controller.signal,
        });
        if (!response.ok) {
          const text = await response.text().catch(() => '');
          throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`);
        }
        const reader = response.body?.getReader();
        if (!reader) throw new Error('no response body');
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (line.startsWith('event: ')) {
              currentEvent = line.slice(7).trim();
            } else if (line.startsWith('data: ')) {
              try {
                const data = JSON.parse(line.slice(6));
                if (currentEvent === 'result') callbacks.onResult?.(data);
                else if (currentEvent === 'done') callbacks.onDone?.(data);
                else if (currentEvent === 'error') callbacks.onError?.(new Error(data?.message || tr('探测失败')));
              } catch {}
            } else if (line === '') {
              currentEvent = '';
            }
          }
        }
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
        }
      }
    })();
    return () => controller.abort();
  },

  // Ad-hoc remote upstream probe (URL + key) for playground.
  listRemoteUpstreamModels: (data: {
    baseUrl: string;
    apiKey: string;
    timeoutMs?: number;
  }) =>
    request('/api/test/remote/models', {
      method: 'POST',
      body: JSON.stringify(data),
      timeoutMs: data.timeoutMs ?? 30_000,
    }),
  probeRemoteUpstream: (data: {
    baseUrl: string;
    apiKey: string;
    protocol: 'completion' | 'anthropic' | 'responses';
    model: string;
    prompt?: string;
    maxTokens?: number;
    timeoutMs?: number;
  }) =>
    request('/api/test/remote/probe', {
      method: 'POST',
      body: JSON.stringify(data),
      timeoutMs: data.timeoutMs ?? 30_000,
    }),

  // Simple chat test from admin panel
  startTestChatJob: (data: TestChatRequestPayload) =>
    request('/api/test/chat/jobs', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getTestChatJob: (jobId: string) =>
    request(`/api/test/chat/jobs/${encodeURIComponent(jobId)}`),
  deleteTestChatJob: (jobId: string) =>
    request(`/api/test/chat/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    }),
  startProxyTestJob: (data: ProxyTestRequestEnvelope) =>
    request('/api/test/proxy/jobs', {
      method: 'POST',
      body: JSON.stringify(data),
      timeoutMs: resolveProxyTestTimeoutMs(data),
    }),
  getProxyTestJob: (jobId: string) =>
    request(`/api/test/proxy/jobs/${encodeURIComponent(jobId)}`),
  deleteProxyTestJob: (jobId: string) =>
    request(`/api/test/proxy/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    }),
  getProxyFileContentDataUrl: async (
    fileId: string,
    options: Pick<RequestOptions, 'signal' | 'timeoutMs'> = {},
  ) => {
    const response = await fetchAuthenticatedResponse(
      `/v1/files/${encodeURIComponent(fileId)}/content`,
      {
        method: 'GET',
        ...options,
      },
    );
    if (!response.ok) {
      throw new Error(await extractResponseErrorMessage(response));
    }

    const mimeType =
      (response.headers.get('content-type') || 'application/octet-stream')
        .split(';')[0]
        .trim() || 'application/octet-stream';
    const filename = parseContentDispositionFilename(
      response.headers.get('content-disposition'),
    );
    const base64 = arrayBufferToBase64(await response.arrayBuffer());
    return {
      filename,
      mimeType,
      data: `data:${mimeType};base64,${base64}`,
    };
  },
  testProxy: proxyTestRequest,
  proxyTest: proxyTestRequest,
  testChat: (data: TestChatRequestPayload) =>
    request('/api/test/chat', { method: 'POST', body: JSON.stringify(data) }),
  testProxyStream: proxyTestStreamRequest,
  proxyTestStream: proxyTestStreamRequest,
  testChatStream: async (
    data: TestChatRequestPayload,
    signal?: AbortSignal,
  ) => {
    const token = getAuthToken(localStorage);
    if (!token) {
      clearAuthSession(localStorage);
      throw new Error('Session expired');
    }
    return fetch('/api/test/chat/stream', {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(data),
    });
  },
};
