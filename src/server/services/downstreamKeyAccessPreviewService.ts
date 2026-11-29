import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { isModelAllowedByPolicyOrAllowedRoutes } from './downstreamApiKeyService.js';
import type { DownstreamRoutingPolicy } from './downstreamPolicyTypes.js';
import { tokenRouter } from './tokenRouter.js';
import { resolveExposedRouteName } from '../shared/routeGroupName.js';

/**
 * "Which models can this downstream key actually reach?" — answered from the
 * same machinery the live router uses, so the editor can show the answer while
 * the operator is still ticking boxes instead of after the first 403.
 *
 * Two classes of reason are kept apart on purpose:
 *
 * - hard: a policy/permission verdict (`模型不在允许列表`, `凭证未允许`, `倍率超限`, …).
 *   These describe what the key may ever reach and do not change minute to minute.
 * - soft: transient runtime state (`通道冷却中`, `最近失败避让`). A model whose every
 *   channel is cooling down is still *reachable* by policy — reporting it as
 *   blocked would make the preview flicker while nothing about the key changed.
 *
 * The split matters because an operator writes the key against the hard set; the
 * soft set is a snapshot of "right now" and is surfaced as a warning instead.
 */

export type AccessPreviewReason = {
  code: string;
  label: string;
  /** How many candidates / models this reason applies to. */
  count: number;
};

export type AccessPreviewModel = {
  model: string;
  reachable: boolean;
  /** Candidates that would be dispatchable for this model right now. */
  channels: number;
  sites: string[];
  credentials: string[];
  /** Present only when `reachable` is false. */
  reasons: AccessPreviewReason[];
  /** Transient runtime state worth showing next to a reachable model. */
  warnings: AccessPreviewReason[];
};

export type AccessPreviewSummary = {
  modelsTotal: number;
  reachable: number;
  blocked: number;
  truncated: boolean;
  /** Aggregated across blocked models, sorted by how many models each reason hits. */
  reasons: AccessPreviewReason[];
};

export type AccessPreviewResult = {
  summary: AccessPreviewSummary;
  models: AccessPreviewModel[];
};

/** Reasons that describe permission/policy, i.e. what the key may reach at all. */
const HARD_REASON_CODES = new Set<string>([
  'source_model_mismatch',
  'channel_disabled',
  'route_unit_unavailable',
  'account_unavailable',
  'site_disabled',
  'downstream_excluded',
  'upstream_rate_exceeded',
  'token_unavailable',
  'context_insufficient',
  'context_unknown',
]);

/** Reasons that only describe the current moment. */
const SOFT_REASON_CODES = new Set<string>([
  'channel_cooldown',
  'recent_failure_avoided',
  'runtime_health_avoided',
  'connectivity_avoided',
]);

const REASON_LABELS: Record<string, string> = {
  model_not_allowed: '模型不在允许列表',
  no_route_channel: '没有可用路由（模型还没有路由或通道）',
  downstream_excluded: '站点或 API Key/令牌不在允许列表',
  upstream_rate_exceeded: '上游分组倍率超出上限，或倍率未知按保守策略排除',
  channel_disabled: '通道被禁用',
  account_unavailable: '账号不可用',
  site_disabled: '站点被禁用',
  token_unavailable: '令牌不可用',
  source_model_mismatch: '来源模型不匹配',
  context_insufficient: '请求上下文超出站点上限',
  context_unknown: '站点上下文未知（严格模式）',
  route_unit_unavailable: '路由单元不可用',
  channel_cooldown: '通道冷却中',
  recent_failure_avoided: '最近失败避让',
  runtime_health_avoided: '运行时熔断避让',
  connectivity_avoided: '连通性避让',
};

const DEFAULT_PREVIEW_LIMIT = 300;
const MAX_PREVIEW_LIMIT = 800;

function reasonLabel(code: string): string {
  return REASON_LABELS[code] ?? code;
}

function addReason(target: Map<string, number>, code: string): void {
  target.set(code, (target.get(code) ?? 0) + 1);
}

function toReasons(counts: Map<string, number>): AccessPreviewReason[] {
  return [...counts.entries()]
    .map(([code, count]) => ({ code, label: reasonLabel(code), count }))
    .sort((left, right) => right.count - left.count || left.code.localeCompare(right.code));
}

function hardReasonsOf(codes: string[] | undefined): string[] {
  return (codes ?? []).filter((code) => HARD_REASON_CODES.has(code));
}

/** Exposed model names the router could serve (enabled routes only). */
export async function listPreviewableModels(limit = DEFAULT_PREVIEW_LIMIT): Promise<{
  models: string[];
  truncated: boolean;
}> {
  const rows = await db.select({
    modelPattern: schema.tokenRoutes.modelPattern,
    displayName: schema.tokenRoutes.displayName,
  }).from(schema.tokenRoutes)
    .where(eq(schema.tokenRoutes.enabled, true))
    .all();

  const models = new Set<string>();
  for (const row of rows) {
    const name = resolveExposedRouteName(row as any).trim();
    if (name) models.add(name);
  }
  const sorted = [...models].sort((left, right) => left.localeCompare(right));
  return { models: sorted.slice(0, limit), truncated: sorted.length > limit };
}

/**
 * Evaluate the draft policy against every routable model.
 *
 * `models` lets the caller narrow the universe (e.g. a search box); when omitted
 * every enabled route is evaluated, capped at `limit`.
 */
export async function previewDownstreamKeyAccess(input: {
  policy: DownstreamRoutingPolicy;
  models?: string[];
  limit?: number;
}): Promise<AccessPreviewResult> {
  const limit = Math.min(
    Math.max(1, Math.trunc(input.limit || DEFAULT_PREVIEW_LIMIT)),
    MAX_PREVIEW_LIMIT,
  );
  const requested = Array.from(new Set(
    (input.models ?? []).map((model) => String(model || '').trim()).filter(Boolean),
  ));
  const universe = requested.length > 0
    ? { models: requested.slice(0, limit), truncated: requested.length > limit }
    : await listPreviewableModels(limit);

  const result: AccessPreviewModel[] = [];
  const summaryReasons = new Map<string, number>();

  for (const model of universe.models) {
    // Mirror the request-time gate first: it answers "is this model allowed at
    // all", including the route-id allow list, before any channel is considered.
    const allowed = await isModelAllowedByPolicyOrAllowedRoutes(model, input.policy);
    if (!allowed) {
      addReason(summaryReasons, 'model_not_allowed');
      result.push({
        model,
        reachable: false,
        channels: 0,
        sites: [],
        credentials: [],
        reasons: toReasons(new Map([['model_not_allowed', 1]])),
        warnings: [],
      });
      continue;
    }

    const decision = await tokenRouter.explainSelection(model, [], input.policy);
    const candidates = decision?.candidates ?? [];
    const eligible = candidates.filter((candidate) => candidate.eligible);
    // A channel that is only cooling down / recently failing is still reachable
    // by policy; count it so the model is not reported as blocked.
    const softOnly = candidates.filter((candidate) => (
      !candidate.eligible && hardReasonsOf(candidate.reasonCodes).length === 0
    ));
    const reached = eligible.length > 0 || softOnly.length > 0;
    const dispatchable = reached ? [...eligible, ...softOnly] : [];

    const warnings = new Map<string, number>();
    for (const candidate of dispatchable) {
      for (const code of candidate.reasonCodes ?? []) {
        if (SOFT_REASON_CODES.has(code)) addReason(warnings, code);
      }
    }

    if (reached) {
      result.push({
        model,
        reachable: true,
        channels: dispatchable.length,
        sites: Array.from(new Set(dispatchable.map((candidate) => candidate.siteName).filter(Boolean))),
        credentials: Array.from(new Set(dispatchable.map((candidate) => (
          `${candidate.siteName}/${candidate.tokenName}`
        )))),
        reasons: [],
        warnings: toReasons(warnings),
      });
      continue;
    }

    // Not reachable: aggregate the hard reasons across candidates. No channel at
    // all (no route / every channel filtered out by the policy) gets its own code
    // so "模型还没建路由" is distinguishable from "被规则挡住".
    const blockedReasons = new Map<string, number>();
    for (const candidate of candidates) {
      for (const code of hardReasonsOf(candidate.reasonCodes)) addReason(blockedReasons, code);
    }
    if (blockedReasons.size === 0) addReason(blockedReasons, 'no_route_channel');
    for (const code of blockedReasons.keys()) addReason(summaryReasons, code);

    result.push({
      model,
      reachable: false,
      channels: 0,
      sites: [],
      credentials: [],
      reasons: toReasons(blockedReasons),
      warnings: [],
    });
  }

  const reachable = result.filter((entry) => entry.reachable).length;
  return {
    summary: {
      modelsTotal: result.length,
      reachable,
      blocked: result.length - reachable,
      truncated: universe.truncated,
      reasons: toReasons(summaryReasons),
    },
    models: result,
  };
}