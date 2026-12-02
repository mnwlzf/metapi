import { setTimeout as delay } from 'node:timers/promises';
import type { IntelligenceQuality } from '../contracts/intelligenceProbe.js';

const ORIGIN = 'https://manxue.ai';
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export type PelicanResult = {
  quality: IntelligenceQuality; reason: string; html: string | null; resultJson: string;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// Store the published assessment and artwork only. Never persist request keys,
// task IDs (which authorize reads/cancellation), or arbitrary echoed fields.
export function parsePelicanResult(payload: unknown, secret: string): PelicanResult {
  const body = record(payload);
  const assessment = record(body.assessment);
  const result = record(body.result);
  const quality = body.status === 'succeeded' && ['normal', 'degraded', 'unknown'].includes(String(assessment.quality))
    ? assessment.quality as IntelligenceQuality : 'error';
  const redact = (value: unknown) => {
    const text = String(value ?? '').split(secret || '\0').join('[redacted]');
    return typeof body.id === 'string' && body.id ? text.split(body.id).join('[redacted task]') : text;
  };
  const sanitized = (value: unknown): unknown => value == null ? null : JSON.parse(JSON.stringify(value, (key, item) => {
    if (key === 'id' || /^(?:api_?key|authorization|access_?token|secret|task_?id|base_?url)$/i.test(key)) return undefined;
    if (typeof item !== 'string') return item;
    return redact(item);
  }));
  const reason = redact(quality === 'error' ? body.error || '检测失败或没有有效评估结果' : assessment.reason || assessment.label || quality);
  const html = typeof result.html === 'string' ? redact(result.html) : null;
  return {
    quality, reason, html,
    resultJson: JSON.stringify({ benchmark: 'pelican', status: String(body.status), phase: body.phase,
      assessment: { quality, label: redact(assessment.label), reason, source: redact(assessment.source) },
      result: sanitized({ ...result, html }), usage: sanitized(body.usage),
    }),
  };
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  if (!response.body) throw new Error('检测接口返回空响应');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new Error('检测结果超过大小限制');
      chunks.push(value);
    }
    return record(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function runPelicanTest(input: {
  baseUrl: string; apiKey: string; model: string; reasoningEffort: string; idempotencyKey: string; signal: AbortSignal;
}): Promise<PelicanResult> {
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(10 * 60_000 + 30_000)]);
  let taskId: string | null = null;
  async function request(path: string, init: RequestInit = {}) {
    const response = await fetch(`${ORIGIN}${path}`, {
      ...init, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const error = new Error(`检测服务 HTTP ${response.status}`) as Error & { retryAfter?: number };
      if (response.status === 429 || response.status === 503) {
        const header = response.headers.get('retry-after');
        const seconds = Number(header);
        const ms = header && !Number.isFinite(seconds) ? Date.parse(header) - Date.now() : seconds * 1000;
        // If the server requests a longer pause, stop this round rather than
        // retrying before Retry-After or keeping the queue blocked indefinitely.
        if (ms > 60_000) throw new Error(`检测服务繁忙，请在 ${Math.ceil(ms / 1000)} 秒后重试`);
        error.retryAfter = Math.max(3000, Number.isFinite(ms) ? ms : 5000);
      }
      throw error;
    }
    return readJson(response);
  }
  async function withBackoff(path: string, init?: RequestInit) {
    for (let retry = 0; ; retry++) {
      try { return await request(path, init); }
      catch (error) {
        const after = (error as { retryAfter?: number }).retryAfter;
        if (after === undefined || retry >= 3) throw error;
        await delay(Math.min(60_000, after * 2 ** retry) + Math.floor(Math.random() * 500), undefined, { signal });
      }
    }
  }
  try {
    let body = await withBackoff('/api/v1/tests', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': input.idempotencyKey },
      body: JSON.stringify({ benchmark: 'pelican', base_url: input.baseUrl, api_key: input.apiKey,
        model: input.model, reasoning_effort: input.reasoningEffort }),
    });
    if (typeof body.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.id)) throw new Error('检测服务返回无效任务 ID');
    taskId = body.id;
    while (!['succeeded', 'failed', 'cancelled'].includes(String(body.status))) {
      await delay(3000, undefined, { signal });
      body = await withBackoff(`/api/v1/tests/${encodeURIComponent(taskId)}`);
    }
    taskId = null;
    return parsePelicanResult(body, input.apiKey);
  } finally {
    if (taskId) {
      // Cancellation uses a separate short timeout because the run signal may
      // already be aborted. This prevents abandoned upstream generation.
      await fetch(`${ORIGIN}/api/v1/tests/${encodeURIComponent(taskId)}`, {
        method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(5000),
      }).then((response) => response.body?.cancel()).catch(() => {});
    }
  }
}
