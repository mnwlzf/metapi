import { sqliteTable, text, integer, real, uniqueIndex, index, check, customType } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import { encryptCredential, readCredential } from '../shared/credentialCrypto.js';

/**
 * Transparent at-rest encryption for credential columns. Legacy plaintext
 * values pass through on read (forward compatibility) and are re-encrypted by
 * the boot migration; every new write is sealed.
 */
const unreadableReported = new Set<string>();

/**
 * A credential sealed under a key that is no longer configured (the desktop
 * build used to rotate it every launch) must not take down every route that
 * reads the column: present it as empty so the UI opens and the user can
 * re-enter it, and say so once per purpose in the log.
 */
function unreadableCredential(purpose: string): string {
  if (!unreadableReported.has(purpose)) {
    unreadableReported.add(purpose);
    console.warn(
      `[credentials] stored ${purpose} values cannot be decrypted with the configured secret `
      + '(ACCOUNT_CREDENTIAL_SECRET changed?); they are shown as empty until re-entered',
    );
  }
  return '';
}

function encryptedText(purpose: import('../shared/credentialCrypto.js').CredentialPurpose, deterministic = false) {
  return customType<{ data: string; driverData: string }>({
    dataType() {
      return 'text';
    },
    toDriver(value: string): string {
      return value.trim() === '' ? value : encryptCredential(value, purpose, { deterministic });
    },
    fromDriver(value: string): string {
      if (value.trim() === '') return value;
      try {
        return readCredential(value, purpose);
      } catch {
        return unreadableCredential(purpose);
      }
    },
  });
}

const siteApiKeyText = encryptedText('site.api_key');
const accountAccessTokenText = encryptedText('account.access_token');
const accountApiTokenText = encryptedText('account.api_token');
const accountTokenText = encryptedText('account_token.token');
// Downstream keys are looked up by equality on every request; deterministic
// ciphertext keeps that query indexable without a separate hash column.
const downstreamKeyText = encryptedText('downstream.key', true);

export const sites = sqliteTable('sites', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  url: text('url').notNull(),
  externalCheckinUrl: text('external_checkin_url'),
  platform: text('platform').notNull(), // 'new-api' | 'one-api' | 'sub2api' | 'openai' | 'claude' | 'gemini' | 'codex' | 'gemini-cli' | 'antigravity'
  proxyUrl: text('proxy_url'),
  customHeaders: text('custom_headers'),
  paramOverride: text('param_override'), // JSON: merged into outbound JSON request body (top-level keys win)
  customHeadersOverrideRequestHeaders: integer('custom_headers_override_request_headers', { mode: 'boolean' }).default(false),
  protocolProfile: text('protocol_profile'), // JSON: preferResponses/requireCodexClient/credentialMode
  status: text('status').notNull().default('active'), // 'active' | 'disabled'
  isPinned: integer('is_pinned', { mode: 'boolean' }).default(false),
  sortOrder: integer('sort_order').default(0),
  globalWeight: real('global_weight').default(1),
  apiKey: siteApiKeyText('api_key'),
  postRefreshProbeEnabled: integer('post_refresh_probe_enabled', { mode: 'boolean' }).default(false),
  postRefreshProbeModel: text('post_refresh_probe_model').default(''),
  postRefreshProbeScope: text('post_refresh_probe_scope').default('single'),
  postRefreshProbeLatencyThresholdMs: integer('post_refresh_probe_latency_threshold_ms').default(0),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  statusIdx: index('sites_status_idx').on(table.status),
  platformUrlUnique: uniqueIndex('sites_platform_url_unique').on(table.platform, table.url),
}));

export const siteApiEndpoints = sqliteTable('site_api_endpoints', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).default(true),
  sortOrder: integer('sort_order').default(0),
  cooldownUntil: text('cooldown_until'),
  lastSelectedAt: text('last_selected_at'),
  lastFailedAt: text('last_failed_at'),
  lastFailureReason: text('last_failure_reason'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  siteUrlUnique: uniqueIndex('site_api_endpoints_site_url_unique').on(table.siteId, table.url),
  siteEnabledSortIdx: index('site_api_endpoints_site_enabled_sort_idx').on(table.siteId, table.enabled, table.sortOrder),
  siteCooldownIdx: index('site_api_endpoints_site_cooldown_idx').on(table.siteId, table.cooldownUntil),
}));

export const siteDisabledModels = sqliteTable('site_disabled_models', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  // NULL = disabled for every key of the site; set = disabled for this key only.
  accountId: integer('account_id').references(() => accounts.id, { onDelete: 'cascade' }),
  /**
   * Which upstream key the verdict belongs to; 0 = the whole account.
   *
   * A model is served (or not) by the *token's group*: the relay answers "not
   * supported by any configured account in this group", which says nothing about
   * the account's other keys. Disabling account-wide from one key's answer is
   * what removed models that another key served fine.
   *
   * 0 rather than NULL on purpose: SQLite/MySQL treat NULLs in a unique index as
   * distinct, which would let duplicate "whole account" rows through.
   */
  tokenId: integer('token_id').notNull().default(0),
  modelName: text('model_name').notNull(),
  // Why the row exists, so automatic recovery knows what it may undo:
  // 'probe'  — written by a connectivity probe that got a definite "not
  //            supported" answer. Auto-reverted once that model answers again.
  // 'manual' — the operator disabled it (per-key editor). Sticky user intent.
  // 'policy' — new-model policy disabled it. Sticky.
  // NULL     — rows written before this column existed; treated like 'probe'
  //            so an already-stuck model can recover on a confirmed success.
  source: text('source'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
}, (table) => ({
  siteAccountTokenModelUnique: uniqueIndex('site_disabled_models_site_account_token_model_unique').on(table.siteId, table.accountId, table.tokenId, table.modelName),
  siteIdIdx: index('site_disabled_models_site_id_idx').on(table.siteId),
  accountIdIdx: index('site_disabled_models_account_id_idx').on(table.accountId),
}));

// Per-site effective context window, learned from live traffic / metadata /
// manual entry. `model_name` is the canonical form used for matching;
// `model_name_raw` keeps the last observed upstream spelling. `source`:
// 'error' (parsed from an upstream context-overflow error), 'usage' (only a
// lower bound observed), 'manual' (user-pinned, never auto-overwritten).
export const siteModelContext = sqliteTable('site_model_context', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  modelName: text('model_name').notNull(),
  modelNameRaw: text('model_name_raw'),
  contextLimit: integer('context_limit'),
  source: text('source').notNull().default('error'),
  observedMaxPrompt: integer('observed_max_prompt'),
  note: text('note'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  siteModelUnique: uniqueIndex('site_model_context_site_model_unique').on(table.siteId, table.modelName),
  siteIdIdx: index('site_model_context_site_id_idx').on(table.siteId),
}));

export const accounts = sqliteTable('accounts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  username: text('username'),
  accessToken: accountAccessTokenText('access_token').notNull(),
  apiToken: accountApiTokenText('api_token'),
  balance: real('balance').default(0),
  balanceUsed: real('balance_used').default(0),
  quota: real('quota').default(0),
  unitCost: real('unit_cost'),
  valueScore: real('value_score').default(0),
  status: text('status').default('active'), // 'active' | 'disabled' | 'expired'
  intelligenceBlocked: integer('intelligence_blocked', { mode: 'boolean' }).notNull().default(false),
  isPinned: integer('is_pinned', { mode: 'boolean' }).default(false),
  sortOrder: integer('sort_order').default(0),
  checkinEnabled: integer('checkin_enabled', { mode: 'boolean' }).default(true),
  lastCheckinAt: text('last_checkin_at'),
  lastBalanceRefresh: text('last_balance_refresh'),
  extraConfig: text('extra_config'), // JSON string
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  siteIdIdx: index('accounts_site_id_idx').on(table.siteId),
  statusIdx: index('accounts_status_idx').on(table.status),
  siteStatusIdx: index('accounts_site_status_idx').on(table.siteId, table.status),
}));

export const accountTokens = sqliteTable('account_tokens', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  token: accountTokenText('token').notNull(),
  tokenGroup: text('token_group'),
  valueStatus: text('value_status').notNull().default('ready'),
  source: text('source').default('manual'), // 'manual' | 'sync' | 'legacy'
  enabled: integer('enabled', { mode: 'boolean' }).default(true),
  isDefault: integer('is_default', { mode: 'boolean' }).default(false),
  manualDisabled: integer('manual_disabled', { mode: 'boolean' }).notNull().default(false),
  intelligenceBlocked: integer('intelligence_blocked', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  accountIdIdx: index('account_tokens_account_id_idx').on(table.accountId),
  accountEnabledIdx: index('account_tokens_account_enabled_idx').on(table.accountId, table.enabled),
  enabledIdx: index('account_tokens_enabled_idx').on(table.enabled),
}));

// Manual enablement stays on accounts/account_tokens; intelligence quarantine is
// independent so neither a successful probe nor upstream sync can enable a
// credential the operator disabled.
export const intelligenceProbeKeys = sqliteTable('intelligence_probe_keys', {
  id: text('id').primaryKey(),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  tokenId: integer('token_id').references(() => accountTokens.id, { onDelete: 'cascade' }),
  mode: text('mode').notNull().default('auto'),
  model: text('model'),
  lastRunAt: text('last_run_at'),
  lastQuality: text('last_quality'),
  lastReason: text('last_reason'),
  lastModel: text('last_model'),
  lastRunId: text('last_run_id'),
}, (table) => ({
  accountIdx: index('intelligence_probe_keys_account_idx').on(table.accountId),
}));

export const intelligenceProbeLogs = sqliteTable('intelligence_probe_logs', {
  id: text('id').primaryKey(),
  runId: text('run_id').notNull(),
  keyId: text('key_id').notNull(),
  siteName: text('site_name').notNull(),
  keyName: text('key_name').notNull(),
  siteId: integer('site_id').references(() => sites.id, { onDelete: 'set null' }),
  accountId: integer('account_id').references(() => accounts.id, { onDelete: 'set null' }),
  tokenId: integer('token_id').references(() => accountTokens.id, { onDelete: 'set null' }),
  model: text('model').notNull(),
  rate: real('rate'),
  attempt: integer('attempt').notNull(),
  status: text('status').notNull(),
  reason: text('reason'),
  hasHtml: integer('has_html', { mode: 'boolean' }).notNull().default(false),
  resultJson: text('result_json'),
  startedAt: text('started_at').notNull(),
  finishedAt: text('finished_at'),
  expiresAt: text('expires_at').notNull(),
}, (table) => ({
  expiresIdx: index('intelligence_probe_logs_expires_idx').on(table.expiresAt),
  keyStartedIdx: index('intelligence_probe_logs_key_started_idx').on(table.keyId, table.startedAt),
  startedIdx: index('intelligence_probe_logs_started_idx').on(table.startedAt),
}));

export const checkinLogs = sqliteTable('checkin_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  status: text('status').notNull(), // 'success' | 'failed' | 'skipped'
  message: text('message'),
  reward: text('reward'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
}, (table) => ({
  accountCreatedIdx: index('checkin_logs_account_created_at_idx').on(table.accountId, table.createdAt),
  createdAtIdx: index('checkin_logs_created_at_idx').on(table.createdAt),
  statusIdx: index('checkin_logs_status_idx').on(table.status),
}));

export const modelAvailability = sqliteTable('model_availability', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  modelName: text('model_name').notNull(),
  available: integer('available', { mode: 'boolean' }),
  // null = never connectivity-tested; true/false = probe or live traffic result
  connectivity: integer('connectivity', { mode: 'boolean' }),
  isManual: integer('is_manual', { mode: 'boolean' }).default(false),
  latencyMs: integer('latency_ms'),
  checkedAt: text('checked_at').default(sql`(datetime('now'))`),
  // Connectivity health window: a single failed request is no longer enough to
  // soft-avoid a channel (see routeConnectivityPolicy).
  consecutiveHardFailures: integer('consecutive_hard_failures').notNull().default(0),
  consecutiveSuccesses: integer('consecutive_successes').notNull().default(0),
  hardFailureBits: integer('hard_failure_bits').notNull().default(0),
  hardFailureSamples: integer('hard_failure_samples').notNull().default(0),
}, (table) => ({
  accountModelUnique: uniqueIndex('model_availability_account_model_unique').on(table.accountId, table.modelName),
  accountAvailableIdx: index('model_availability_account_available_idx').on(table.accountId, table.available),
  modelNameIdx: index('model_availability_model_name_idx').on(table.modelName),
}));

export const tokenModelAvailability = sqliteTable('token_model_availability', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  tokenId: integer('token_id').notNull().references(() => accountTokens.id, { onDelete: 'cascade' }),
  modelName: text('model_name').notNull(),
  available: integer('available', { mode: 'boolean' }),
  connectivity: integer('connectivity', { mode: 'boolean' }),
  latencyMs: integer('latency_ms'),
  checkedAt: text('checked_at').default(sql`(datetime('now'))`),
}, (table) => ({
  tokenModelUnique: uniqueIndex('token_model_availability_token_model_unique').on(table.tokenId, table.modelName),
  tokenAvailableIdx: index('token_model_availability_token_available_idx').on(table.tokenId, table.available),
  modelNameIdx: index('token_model_availability_model_name_idx').on(table.modelName),
  availableIdx: index('token_model_availability_available_idx').on(table.available),
}));

export const tokenRoutes = sqliteTable('token_routes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  modelPattern: text('model_pattern').notNull(),
  displayName: text('display_name'),
  displayIcon: text('display_icon'),
  routeMode: text('route_mode').default('pattern'),
  modelMapping: text('model_mapping'), // JSON
  decisionSnapshot: text('decision_snapshot'), // JSON
  decisionRefreshedAt: text('decision_refreshed_at'),
  enabled: integer('enabled', { mode: 'boolean' }).default(true),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  modelPatternIdx: index('token_routes_model_pattern_idx').on(table.modelPattern),
  enabledIdx: index('token_routes_enabled_idx').on(table.enabled),
}));

export const routeGroupSources = sqliteTable('route_group_sources', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  groupRouteId: integer('group_route_id').notNull().references(() => tokenRoutes.id, { onDelete: 'cascade' }),
  sourceRouteId: integer('source_route_id').notNull().references(() => tokenRoutes.id, { onDelete: 'cascade' }),
}, (table) => ({
  groupSourceUnique: uniqueIndex('route_group_sources_group_source_unique').on(table.groupRouteId, table.sourceRouteId),
  sourceRouteIdx: index('route_group_sources_source_route_id_idx').on(table.sourceRouteId),
}));

export const routeChannels = sqliteTable('route_channels', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  routeId: integer('route_id').notNull().references(() => tokenRoutes.id, { onDelete: 'cascade' }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  tokenId: integer('token_id').references(() => accountTokens.id, { onDelete: 'set null' }),
  sourceModel: text('source_model'),
  priority: integer('priority').default(0),
  weight: integer('weight').default(10),
  enabled: integer('enabled', { mode: 'boolean' }).default(true),
  manualOverride: integer('manual_override', { mode: 'boolean' }).default(false),
  requestOverrideRules: text('request_override_rules'), // JSON array of safe body operations
  successCount: integer('success_count').default(0),
  failCount: integer('fail_count').default(0),
  totalLatencyMs: integer('total_latency_ms').default(0),
  totalCost: real('total_cost').default(0),
  lastUsedAt: text('last_used_at'),
  lastSelectedAt: text('last_selected_at'),
  lastFailAt: text('last_fail_at'),
  consecutiveFailCount: integer('consecutive_fail_count').notNull().default(0),
  cooldownLevel: integer('cooldown_level').notNull().default(0),
  cooldownUntil: text('cooldown_until'),
}, (table) => ({
  routeIdIdx: index('route_channels_route_id_idx').on(table.routeId),
  accountIdIdx: index('route_channels_account_id_idx').on(table.accountId),
  tokenIdIdx: index('route_channels_token_id_idx').on(table.tokenId),
  routeEnabledIdx: index('route_channels_route_enabled_idx').on(table.routeId, table.enabled),
  routeTokenIdx: index('route_channels_route_token_idx').on(table.routeId, table.tokenId),
}));

export const proxyLogs = sqliteTable('proxy_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  routeId: integer('route_id'),
  channelId: integer('channel_id'),
  accountId: integer('account_id'),
  downstreamApiKeyId: integer('downstream_api_key_id'),
  modelRequested: text('model_requested'),
  modelActual: text('model_actual'),
  // The model the upstream itself reported in its response body. model_actual
  // is what routing decided to send; this is what actually answered (relays
  // swap aliases and rename models). Display-only.
  responseModel: text('response_model'),
  status: text('status'), // 'success' | 'failed' | 'retried'
  httpStatus: integer('http_status'),
  isStream: integer('is_stream', { mode: 'boolean' }),
  firstByteLatencyMs: integer('first_byte_latency_ms'),
  latencyMs: integer('latency_ms'),
  promptTokens: integer('prompt_tokens'),
  completionTokens: integer('completion_tokens'),
  totalTokens: integer('total_tokens'),
  // Cache token split, persisted so the usage log list can show real input
  // (upstreams may report prompt_tokens WITHOUT the cached prefix, e.g.
  // prompt_tokens=3 + cache_read=50483 with promptTokensIncludeCache=false).
  cacheReadTokens: integer('cache_read_tokens'),
  cacheCreationTokens: integer('cache_creation_tokens'),
  // Reasoning effort the downstream client asked for (chat/completions:
  // `reasoning_effort`, responses: `reasoning.effort`). Display-only — nothing
  // in the routing or billing path branches on it.
  reasoningEffort: text('reasoning_effort'),
  // The token group's upstream consumption multiplier THIS request billed at.
  //
  // Persisted per row on purpose: upstream reprices groups at will, and the
  // multiplier only lives in short-lived (5-10 minute) metadata caches, so a
  // read-time re-derivation answers "unknown" for older rows and — worse —
  // relabels a request made at 0.01x with today's 0.20x. Null means the
  // multiplier was genuinely unknown when the row was written; never 1x.
  tokenGroupRate: real('token_group_rate'),
  // Request-time downstream key rate bounds. Null means this row predates
  // range snapshots; a JSON object with null bounds means the key was unbounded.
  downstreamRateRangeSnapshot: text('downstream_rate_range_snapshot'),
  estimatedCost: real('estimated_cost'),
  billingDetails: text('billing_details'),
  clientFamily: text('client_family'),
  clientAppId: text('client_app_id'),
  clientAppName: text('client_app_name'),
  clientConfidence: text('client_confidence'),
  errorMessage: text('error_message'),
  requestTraceId: text('request_trace_id'),
  // Snapshot of the upstream token the channel held at write time.
  // Channel rows are re-derived by patternRouteChannelSyncService, so a
  // channel_id lookup would report the token a channel holds NOW, not the
  // token this request actually consumed. Persisting the id at write time
  // keeps historical rows (and their billings) attributable. Null on rows
  // written before the column existed, and for key-addressable sites whose
  // traffic is already identified by the account row.
  tokenId: integer('token_id'),
  retryCount: integer('retry_count').default(0),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
}, (table) => ({
  createdAtIdx: index('proxy_logs_created_at_idx').on(table.createdAt),
  accountCreatedIdx: index('proxy_logs_account_created_at_idx').on(table.accountId, table.createdAt),
  statusCreatedIdx: index('proxy_logs_status_created_at_idx').on(table.status, table.createdAt),
  modelActualCreatedIdx: index('proxy_logs_model_actual_created_at_idx').on(table.modelActual, table.createdAt),
  downstreamKeyCreatedIdx: index('proxy_logs_downstream_api_key_created_at_idx').on(table.downstreamApiKeyId, table.createdAt),
  clientAppCreatedIdx: index('proxy_logs_client_app_id_created_at_idx').on(table.clientAppId, table.createdAt),
  clientFamilyCreatedIdx: index('proxy_logs_client_family_created_at_idx').on(table.clientFamily, table.createdAt),
  requestTraceCreatedIdx: index('proxy_logs_request_trace_id_created_at_idx').on(table.requestTraceId, table.createdAt),
  tokenCreatedIdx: index('proxy_logs_token_id_created_at_idx').on(table.tokenId, table.createdAt),
}));

export const proxyDebugTraces = sqliteTable('proxy_debug_traces', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  downstreamPath: text('downstream_path').notNull(),
  clientKind: text('client_kind'),
  sessionId: text('session_id'),
  traceHint: text('trace_hint'),
  requestedModel: text('requested_model'),
  downstreamApiKeyId: integer('downstream_api_key_id'),
  requestHeadersJson: text('request_headers_json'),
  requestBodyJson: text('request_body_json'),
  stickySessionKey: text('sticky_session_key'),
  stickyHitChannelId: integer('sticky_hit_channel_id'),
  selectedChannelId: integer('selected_channel_id'),
  selectedRouteId: integer('selected_route_id'),
  selectedAccountId: integer('selected_account_id'),
  selectedSiteId: integer('selected_site_id'),
  selectedSitePlatform: text('selected_site_platform'),
  endpointCandidatesJson: text('endpoint_candidates_json'),
  endpointRuntimeStateJson: text('endpoint_runtime_state_json'),
  decisionSummaryJson: text('decision_summary_json'),
  finalStatus: text('final_status'),
  finalHttpStatus: integer('final_http_status'),
  finalUpstreamPath: text('final_upstream_path'),
  finalResponseHeadersJson: text('final_response_headers_json'),
  finalResponseBodyJson: text('final_response_body_json'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  createdAtIdx: index('proxy_debug_traces_created_at_idx').on(table.createdAt),
  sessionCreatedIdx: index('proxy_debug_traces_session_created_at_idx').on(table.sessionId, table.createdAt),
  modelCreatedIdx: index('proxy_debug_traces_model_created_at_idx').on(table.requestedModel, table.createdAt),
  finalStatusCreatedIdx: index('proxy_debug_traces_final_status_created_at_idx').on(table.finalStatus, table.createdAt),
}));

export const proxyDebugAttempts = sqliteTable('proxy_debug_attempts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  traceId: integer('trace_id').notNull().references(() => proxyDebugTraces.id, { onDelete: 'cascade' }),
  attemptIndex: integer('attempt_index').notNull(),
  endpoint: text('endpoint').notNull(),
  requestPath: text('request_path').notNull(),
  targetUrl: text('target_url').notNull(),
  runtimeExecutor: text('runtime_executor'),
  requestHeadersJson: text('request_headers_json'),
  requestBodyJson: text('request_body_json'),
  responseStatus: integer('response_status'),
  responseHeadersJson: text('response_headers_json'),
  responseBodyJson: text('response_body_json'),
  rawErrorText: text('raw_error_text'),
  recoverApplied: integer('recover_applied', { mode: 'boolean' }).default(false),
  downgradeDecision: integer('downgrade_decision', { mode: 'boolean' }).default(false),
  downgradeReason: text('downgrade_reason'),
  memoryWriteJson: text('memory_write_json'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
}, (table) => ({
  traceAttemptUnique: uniqueIndex('proxy_debug_attempts_trace_attempt_unique').on(table.traceId, table.attemptIndex),
  traceCreatedIdx: index('proxy_debug_attempts_trace_created_at_idx').on(table.traceId, table.createdAt),
}));

export const proxyVideoTasks = sqliteTable('proxy_video_tasks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  publicId: text('public_id').notNull(),
  upstreamVideoId: text('upstream_video_id').notNull(),
  siteUrl: text('site_url').notNull(),
  tokenValue: text('token_value').notNull(),
  requestedModel: text('requested_model'),
  actualModel: text('actual_model'),
  channelId: integer('channel_id'),
  accountId: integer('account_id'),
  statusSnapshot: text('status_snapshot'),
  upstreamResponseMeta: text('upstream_response_meta'),
  lastUpstreamStatus: integer('last_upstream_status'),
  lastPolledAt: text('last_polled_at'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  publicIdUnique: uniqueIndex('proxy_video_tasks_public_id_unique').on(table.publicId),
  upstreamVideoIdIdx: index('proxy_video_tasks_upstream_video_id_idx').on(table.upstreamVideoId),
  createdAtIdx: index('proxy_video_tasks_created_at_idx').on(table.createdAt),
}));

export const proxyFiles = sqliteTable('proxy_files', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  publicId: text('public_id').notNull(),
  ownerType: text('owner_type').notNull(),
  ownerId: text('owner_id').notNull(),
  filename: text('filename').notNull(),
  mimeType: text('mime_type').notNull(),
  purpose: text('purpose'),
  byteSize: integer('byte_size').notNull(),
  sha256: text('sha256').notNull(),
  contentBase64: text('content_base64').notNull(),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
  deletedAt: text('deleted_at'),
}, (table) => ({
  publicIdUnique: uniqueIndex('proxy_files_public_id_unique').on(table.publicId),
  ownerLookupIdx: index('proxy_files_owner_lookup_idx').on(table.ownerType, table.ownerId, table.deletedAt),
}));

export const probeLogs = sqliteTable('probe_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  // Which upstream key was probed. A model is served by the token's group, not by
  // the account as a whole, so a verdict without the token is unattributable —
  // and unattributable verdicts is exactly what disabled models that another key
  // of the same account could serve. NULL for rows written before this column.
  tokenId: integer('token_id').references(() => accountTokens.id, { onDelete: 'set null' }),
  // One probe run (a manual "probe all", a post-refresh pass, …). Lets the log
  // page fold hundreds of rows back into the batch that produced them.
  runId: text('run_id'),
  modelName: text('model_name').notNull(),
  questionCategory: text('question_category').notNull(), // 'math' | 'logic' | 'knowledge' | 'reasoning'
  questionText: text('question_text').notNull(),
  responseText: text('response_text'),
  status: text('status').notNull(), // 'success' | 'failed' | 'timeout'
  latencyMs: integer('latency_ms'),
  tokensUsed: integer('tokens_used'),
  /**
   * What this single probe cost, in USD. Every probe is a real billed upstream
   * call, so "how much did probing itself spend" has to be answerable; the value
   * is this instance's price model for the same usage (the site's own ledger
   * cannot be attributed per probe without a per-request id).
   */
  estimatedCost: real('estimated_cost'),
  errorMessage: text('error_message'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
}, (table) => ({
  createdAtIdx: index('probe_logs_created_at_idx').on(table.createdAt),
  siteCreatedIdx: index('probe_logs_site_created_at_idx').on(table.siteId, table.createdAt),
  accountCreatedIdx: index('probe_logs_account_created_at_idx').on(table.accountId, table.createdAt),
  modelCreatedIdx: index('probe_logs_model_created_at_idx').on(table.modelName, table.createdAt),
  statusCreatedIdx: index('probe_logs_status_created_at_idx').on(table.status, table.createdAt),
  tokenCreatedIdx: index('probe_logs_token_created_at_idx').on(table.tokenId, table.createdAt),
  runIdx: index('probe_logs_run_idx').on(table.runId),
}));

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value'), // JSON
});

// Confirmed accounting reports are permanent, independent of cache/log retention
// and site/group lifecycles. A day is inserted once and never recomputed in place.
const reportText = customType<{ data: string; driverData: string }>({ dataType: () => 'longtext' });
export const profitReportArchives = sqliteTable('profit_report_archives', {
  day: text('day').primaryKey(),
  version: integer('version').notNull(),
  timeZone: text('time_zone').notNull(),
  archivedAt: text('archived_at').notNull(),
  note: text('note').notNull(),
  revenue: real('revenue').notNull(),
  upstream: real('upstream').notNull(),
  profit: real('profit').notNull(),
  payload: reportText('payload').notNull(),
  digest: text('digest').notNull(),
});

export const adminSnapshots = sqliteTable('admin_snapshots', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  namespace: text('namespace').notNull(),
  snapshotKey: text('snapshot_key').notNull(),
  payload: text('payload').notNull(),
  generatedAt: text('generated_at').notNull(),
  expiresAt: text('expires_at').notNull(),
  staleUntil: text('stale_until').notNull(),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  namespaceKeyUnique: uniqueIndex('admin_snapshots_namespace_key_unique').on(table.namespace, table.snapshotKey),
  expiresAtIdx: index('admin_snapshots_expires_at_idx').on(table.expiresAt),
  staleUntilIdx: index('admin_snapshots_stale_until_idx').on(table.staleUntil),
}));

export const analyticsProjectionCheckpoints = sqliteTable('analytics_projection_checkpoints', {
  projectorKey: text('projector_key').primaryKey(),
  timeZone: text('time_zone').notNull().default('Local'),
  lastProxyLogId: integer('last_proxy_log_id').notNull().default(0),
  watermarkCreatedAt: text('watermark_created_at'),
  leaseOwner: text('lease_owner'),
  leaseToken: text('lease_token'),
  leaseExpiresAt: text('lease_expires_at'),
  recomputeFromId: integer('recompute_from_id'),
  recomputeRequestedAt: text('recompute_requested_at'),
  recomputeReason: text('recompute_reason'),
  recomputeStartedAt: text('recompute_started_at'),
  recomputeCompletedAt: text('recompute_completed_at'),
  lastProjectedAt: text('last_projected_at'),
  lastSuccessfulAt: text('last_successful_at'),
  lastError: text('last_error'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  recomputeFromIdIdx: index('analytics_projection_checkpoints_recompute_from_id_idx').on(table.recomputeFromId),
  leaseExpiresAtIdx: index('analytics_projection_checkpoints_lease_expires_at_idx').on(table.leaseExpiresAt),
}));

export const siteDayUsage = sqliteTable('site_day_usage', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  localDay: text('local_day').notNull(),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  totalCalls: integer('total_calls').notNull().default(0),
  successCalls: integer('success_calls').notNull().default(0),
  failedCalls: integer('failed_calls').notNull().default(0),
  totalTokens: integer('total_tokens').notNull().default(0),
  totalSummarySpend: real('total_summary_spend').notNull().default(0),
  totalSiteSpend: real('total_site_spend').notNull().default(0),
  totalLatencyMs: integer('total_latency_ms').notNull().default(0),
  latencyCount: integer('latency_count').notNull().default(0),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  daySiteUnique: uniqueIndex('site_day_usage_day_site_unique').on(table.localDay, table.siteId),
  dayIdx: index('site_day_usage_day_idx').on(table.localDay),
  siteIdx: index('site_day_usage_site_id_idx').on(table.siteId),
  nonNegative: check(
    'site_day_usage_non_negative',
    sql`${table.totalCalls} >= 0 and ${table.successCalls} >= 0 and ${table.failedCalls} >= 0 and ${table.totalTokens} >= 0 and ${table.totalSummarySpend} >= 0 and ${table.totalSiteSpend} >= 0 and ${table.totalLatencyMs} >= 0 and ${table.latencyCount} >= 0`,
  ),
}));

export const siteHourUsage = sqliteTable('site_hour_usage', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  bucketStartUtc: text('bucket_start_utc').notNull(),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  totalCalls: integer('total_calls').notNull().default(0),
  successCalls: integer('success_calls').notNull().default(0),
  failedCalls: integer('failed_calls').notNull().default(0),
  totalTokens: integer('total_tokens').notNull().default(0),
  totalSummarySpend: real('total_summary_spend').notNull().default(0),
  totalSiteSpend: real('total_site_spend').notNull().default(0),
  totalLatencyMs: integer('total_latency_ms').notNull().default(0),
  latencyCount: integer('latency_count').notNull().default(0),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  hourSiteUnique: uniqueIndex('site_hour_usage_hour_site_unique').on(table.bucketStartUtc, table.siteId),
  hourIdx: index('site_hour_usage_hour_idx').on(table.bucketStartUtc),
  siteIdx: index('site_hour_usage_site_id_idx').on(table.siteId),
  nonNegative: check(
    'site_hour_usage_non_negative',
    sql`${table.totalCalls} >= 0 and ${table.successCalls} >= 0 and ${table.failedCalls} >= 0 and ${table.totalTokens} >= 0 and ${table.totalSummarySpend} >= 0 and ${table.totalSiteSpend} >= 0 and ${table.totalLatencyMs} >= 0 and ${table.latencyCount} >= 0`,
  ),
}));

export const modelDayUsage = sqliteTable('model_day_usage', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  localDay: text('local_day').notNull(),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  model: text('model').notNull(),
  totalCalls: integer('total_calls').notNull().default(0),
  successCalls: integer('success_calls').notNull().default(0),
  failedCalls: integer('failed_calls').notNull().default(0),
  totalTokens: integer('total_tokens').notNull().default(0),
  totalSpend: real('total_spend').notNull().default(0),
  totalLatencyMs: integer('total_latency_ms').notNull().default(0),
  latencyCount: integer('latency_count').notNull().default(0),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  daySiteModelUnique: uniqueIndex('model_day_usage_day_site_model_unique').on(table.localDay, table.siteId, table.model),
  dayIdx: index('model_day_usage_day_idx').on(table.localDay),
  siteIdx: index('model_day_usage_site_id_idx').on(table.siteId),
  modelIdx: index('model_day_usage_model_idx').on(table.model),
  nonNegative: check(
    'model_day_usage_non_negative',
    sql`${table.totalCalls} >= 0 and ${table.successCalls} >= 0 and ${table.failedCalls} >= 0 and ${table.totalTokens} >= 0 and ${table.totalSpend} >= 0 and ${table.totalLatencyMs} >= 0 and ${table.latencyCount} >= 0`,
  ),
}));

export const downstreamApiKeys = sqliteTable('downstream_api_keys', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  key: downstreamKeyText('key').notNull(),
  description: text('description'),
  groupName: text('group_name'),
  tags: text('tags'), // JSON array<string>
  enabled: integer('enabled', { mode: 'boolean' }).default(true),
  expiresAt: text('expires_at'),
  maxCost: real('max_cost'),
  minUpstreamRate: real('min_upstream_rate'),
  // Upper bound on the upstream group consumption multiplier (上游消耗倍率)
  // this key may be routed through. null = no bound. Enforced by the router as
  // a hard eligibility filter, so a key sold at 0.6x can never land on a 0.8x
  // upstream group.
  maxUpstreamRate: real('max_upstream_rate'),
  usedCost: real('used_cost').default(0),
  maxRequests: integer('max_requests'),
  usedRequests: integer('used_requests').default(0),
  maxRpm: integer('max_rpm'),
  maxInflight: integer('max_inflight'),
  maxDailyRequests: integer('max_daily_requests'),
  maxDailyCost: real('max_daily_cost'),
  dailyUsedRequests: integer('daily_used_requests').default(0),
  dailyUsedCost: real('daily_used_cost').default(0),
  dailyWindowDate: text('daily_window_date'),
  sensitiveWordDetection: integer('sensitive_word_detection', { mode: 'boolean' }),
  supportedModels: text('supported_models'), // JSON array<string>
  modelMappings: text('model_mappings'), // JSON array<{from,to}>; first match wins, applied once
  allowedRouteIds: text('allowed_route_ids'), // JSON array<number>
  siteWeightMultipliers: text('site_weight_multipliers'), // JSON object { [siteId]: multiplier }
  allowedSiteIds: text('allowed_site_ids'), // JSON array<number>; empty/null = all sites allowed
  allowedCredentialRefs: text('allowed_credential_refs'), // JSON array<DownstreamCredentialRef>; empty/null = all credentials allowed
  excludedSiteIds: text('excluded_site_ids'), // JSON array<number>; legacy, converted to allowed_site_ids at startup
  excludedCredentialRefs: text('excluded_credential_refs'), // JSON array<DownstreamExcludedCredentialRef>; legacy, converted to allowed_credential_refs at startup
  lastUsedAt: text('last_used_at'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
}, (table) => ({
  keyUnique: uniqueIndex('downstream_api_keys_key_unique').on(table.key),
  nameIdx: index('downstream_api_keys_name_idx').on(table.name),
  enabledIdx: index('downstream_api_keys_enabled_idx').on(table.enabled),
  expiresAtIdx: index('downstream_api_keys_expires_at_idx').on(table.expiresAt),
}));

export const siteAnnouncements = sqliteTable('site_announcements', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  siteId: integer('site_id').notNull().references(() => sites.id, { onDelete: 'cascade' }),
  platform: text('platform').notNull(),
  sourceKey: text('source_key').notNull(),
  title: text('title').notNull(),
  content: text('content').notNull(),
  level: text('level').notNull().default('info'),
  sourceUrl: text('source_url'),
  startsAt: text('starts_at'),
  endsAt: text('ends_at'),
  upstreamCreatedAt: text('upstream_created_at'),
  upstreamUpdatedAt: text('upstream_updated_at'),
  firstSeenAt: text('first_seen_at').default(sql`(datetime('now'))`),
  lastSeenAt: text('last_seen_at').default(sql`(datetime('now'))`),
  readAt: text('read_at'),
  dismissedAt: text('dismissed_at'),
  rawPayload: text('raw_payload'),
}, (table) => ({
  siteSourceKeyUnique: uniqueIndex('site_announcements_site_source_key_unique').on(table.siteId, table.sourceKey),
  siteIdFirstSeenAtIdx: index('site_announcements_site_id_first_seen_at_idx').on(table.siteId, table.firstSeenAt),
  readAtIdx: index('site_announcements_read_at_idx').on(table.readAt),
}));

export const events = sqliteTable('events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  type: text('type').notNull(), // 'checkin' | 'balance' | 'token' | 'proxy' | 'status'
  title: text('title').notNull(),
  message: text('message'),
  level: text('level').notNull().default('info'), // 'info' | 'warning' | 'error'
  read: integer('read', { mode: 'boolean' }).default(false),
  relatedId: integer('related_id'),
  relatedType: text('related_type'), // 'account' | 'site' | 'route'
  createdAt: text('created_at').default(sql`(datetime('now'))`),
}, (table) => ({
  readCreatedIdx: index('events_read_created_at_idx').on(table.read, table.createdAt),
  typeCreatedIdx: index('events_type_created_at_idx').on(table.type, table.createdAt),
  createdAtIdx: index('events_created_at_idx').on(table.createdAt),
}));
