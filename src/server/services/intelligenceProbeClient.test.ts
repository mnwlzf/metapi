import { afterEach, describe, expect, it, vi } from 'vitest';
import { parsePelicanResult, runPelicanTest } from './intelligenceProbeClient.js';

describe('pelican API contract', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
  it('uses the upstream assessment even for reference models and strips credentials and task access IDs', () => {
    const result = parsePelicanResult({ status: 'succeeded', id: 'task-private', api_key: 'sk-secret',
      assessment: { quality: 'degraded', label: '参考', reason: 'sk-secret task-private suspect', source: 'classifier' },
      result: { id: 'task-private', html: '<h1>sk-secret</h1>', title: 'task-private artwork', model: 'model-a' },
    }, 'sk-secret');
    expect(result).toMatchObject({ quality: 'degraded', html: '<h1>[redacted]</h1>' });
    expect(result.resultJson).not.toContain('sk-secret'); expect(result.resultJson).not.toContain('task-private');
    expect(result.reason).not.toContain('task-private');
    expect(result.resultJson).toContain('model-a');
  });
  it.each([{ status: 'failed', assessment: { quality: 'normal' } },
    { status: 'succeeded', assessment: { quality: 'invented' } }, { status: 'succeeded' }])('does not treat task completion as a passing result: %j', (payload) => {
    expect(parsePelicanResult(payload, 'key').quality).toBe('error');
  });
  it('submits pelican with an idempotency key, polls, and returns the assessment', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'test-id', status: 'running' }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ status: 'succeeded', assessment: { quality: 'normal', reason: 'ok' }, result: { html: '<svg />' } }));
    vi.stubGlobal('fetch', fetchMock);
    const work = runPelicanTest({ baseUrl: 'https://relay.example/v1', apiKey: 'sk-test', model: 'manual-model', reasoningEffort: 'high',
      idempotencyKey: 'attempt-id', signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(3001);
    expect((await work).quality).toBe('normal');
    expect(fetchMock.mock.calls[0][0]).toBe('https://manxue.ai/api/v1/tests');
    const options = fetchMock.mock.calls[0][1];
    expect(options.headers).toEqual({ 'Content-Type': 'application/json', 'Idempotency-Key': 'attempt-id' });
    expect(JSON.parse(options.body)).toEqual({ benchmark: 'pelican', base_url: 'https://relay.example/v1', api_key: 'sk-test', model: 'manual-model', reasoning_effort: 'high' });
    expect(fetchMock.mock.calls[1][0]).toBe('https://manxue.ai/api/v1/tests/test-id');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it('honors Retry-After for service rate limiting using the same idempotency key', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '5' } }))
      .mockResolvedValueOnce(Response.json({ id: 'test-id', status: 'succeeded', assessment: { quality: 'normal' } }));
    vi.stubGlobal('fetch', fetchMock);
    const work = runPelicanTest({ baseUrl: 'https://relay.example/v1', apiKey: 'key', model: 'model', reasoningEffort: 'low', idempotencyKey: 'same-key', signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(4900); expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000); await work;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].headers).toEqual(fetchMock.mock.calls[1][1].headers);
  });
  it('does not resubmit uncertain POST failures', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network timeout'));
    vi.stubGlobal('fetch', fetchMock);
    await expect(runPelicanTest({ baseUrl: 'https://relay.example/v1', apiKey: 'key', model: 'model', reasoningEffort: 'low', idempotencyKey: 'id', signal: new AbortController().signal })).rejects.toThrow('network timeout');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('cancels a remote task after local abort', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: 'cancel-id', status: 'running' }, { status: 202 }))
      .mockResolvedValueOnce(new Response(''));
    vi.stubGlobal('fetch', fetchMock);
    const work = runPelicanTest({ baseUrl: 'https://relay.example/v1', apiKey: 'key', model: 'model', reasoningEffort: 'low', idempotencyKey: 'id', signal: controller.signal });
    const rejected = expect(work).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1); controller.abort(); await rejected;
    expect(fetchMock.mock.calls[1][0]).toBe('https://manxue.ai/api/v1/tests/cancel-id');
    expect(fetchMock.mock.calls[1][1].method).toBe('DELETE');
  });
});
