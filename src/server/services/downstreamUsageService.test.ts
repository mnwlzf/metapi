import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('./sub2apiReadOnlyDb.js', () => ({ queryDownstreamDb: mocks.query }));
import { fetchDimensions, fetchDownstreamDay } from './downstreamUsageService.js';

beforeEach(() => vi.resetAllMocks());

describe('Sub2API usage dimensions', () => {
  it('reads the complete group catalog, without the user picker limit', async () => {
    const groups = Array.from({ length: 1005 }, (_, id) => ({ id: id + 1, name: `g${id}`, platform: 'openai', status: 'active' }));
    mocks.query.mockResolvedValueOnce({ ok: true, rows: groups }).mockResolvedValueOnce({ ok: true, rows: [] });
    const result = await fetchDimensions('');
    expect(result.ok && result.dimensions.groups).toHaveLength(1005);
    expect(mocks.query.mock.calls[0][0]).not.toMatch(/LIMIT/);
    expect(mocks.query.mock.calls[0][0]).toContain('deleted_at IS NULL');
    expect(mocks.query.mock.calls[1][0]).toContain('LIMIT 1001');
  });

  it('preserves model, zoned hour and billing dimensions with numeric metrics and missing timing samples', async () => {
    mocks.query.mockResolvedValue({ ok: true, rows: [{
      group_id: '7', group_name: 'free', user_id: '2', user_name: 'me', downstream: '0.5', requests: '3',
      model: 'model-a', hour: '23', billing_type: '1', input_tokens: '100', output_tokens: '20',
      cache_creation_tokens: '0', cache_read_tokens: '30', list_amount: '2', duration_ms: '1000', duration_samples: '2',
      first_token_ms: '0', first_token_samples: '0',
    }] });
    const result = await fetchDownstreamDay({ day: '2026-12-02', timeZone: 'Asia/Shanghai' });
    expect(result.ok && result.rows[0]).toMatchObject({ groupId: 7, downstream: 0.5, requests: 3,
      usage: { model: 'model-a', hour: 23, billingType: 1, metrics: { inputTokens: 100, durationSamples: 2, firstTokenSamples: 0 } } });
    const [query, params] = mocks.query.mock.calls[0];
    expect(params).toEqual(['2026-12-02', 'Asia/Shanghai']);
    expect(query).toContain('ul.created_at >= b.s AND ul.created_at < b.e');
    expect(query).toContain('EXTRACT(HOUR FROM ul.created_at AT TIME ZONE $2)');
    expect(query).toContain('SUM(ul.actual_cost)');
    expect(query).toContain("COALESCE(NULLIF(ul.requested_model, ''), ul.model) AS model");
    expect(query).toContain('GROUP BY ul.group_id, g.name, ul.user_id, u.username, u.email');
    expect(query).toContain("COALESCE(NULLIF(ul.requested_model, ''), ul.model),");
    expect(query).not.toMatch(/WHERE[^]*actual_cost\s*>\s*0/);
    expect(query).not.toContain('deleted_at'); // Historical attribution survives deletion.
  });

  it('returns connection errors without inventing usage', async () => {
    mocks.query.mockResolvedValue({ ok: false, status: 'error', detail: 'timeout' });
    await expect(fetchDownstreamDay({ day: '2026-12-02', timeZone: 'UTC' })).resolves.toEqual({ ok: false, status: 'error', detail: 'timeout' });
  });
});
