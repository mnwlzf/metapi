import type { FastifyInstance } from 'fastify';
import { createRateLimitGuard } from '../../middleware/requestRateLimit.js';
import { fetchDimensions } from '../../services/downstreamUsageService.js';
import { getProfitOverview } from '../../services/profitService.js';
import {
  clearDbConfig,
  describeDbConfig,
  saveDbConfig,
  testDbConnection,
  testDsnConnection,
} from '../../services/sub2apiReadOnlyDb.js';
import type { ProfitMode } from '../../shared/profit.js';

/**
 * HTTP adapter for the profit workspace. Every handler here delegates: the
 * invariants live in `profitService` and `sub2apiReadOnlyDb`.
 *
 * "Not configured yet" is a normal answer, not an error: the read-only database
 * endpoints always return 200 with an explicit status so a fresh install renders
 * an empty state instead of a failed request.
 */

function parseIds(value: unknown): number[] {
  const raw = Array.isArray(value) ? value : [value];
  const ids = new Set<number>();
  for (const item of raw) {
    if (typeof item !== 'string' && typeof item !== 'number') continue;
    for (const part of String(item).split(',')) {
      const parsed = Number(part.trim());
      if (Number.isSafeInteger(parsed) && parsed > 0) ids.add(parsed);
    }
  }
  return [...ids];
}

function parseSiteId(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export async function profitRoutes(app: FastifyInstance) {
  const mutationGuard = createRateLimitGuard({ bucket: 'profit-mutations', max: 20, windowMs: 60_000 });

  app.get('/api/profit/overview', async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const mode: ProfitMode = query.mode === 'settled' ? 'settled' : 'today';
    try {
      return await getProfitOverview({
        mode,
        day: typeof query.day === 'string' ? query.day : undefined,
        siteIds: parseIds(query.siteIds),
        groupIds: parseIds(query.groupIds),
        userIds: parseIds(query.userIds),
      });
    } catch (error) {
      return reply.code(500).send({ message: error instanceof Error ? error.message : 'profit-overview-failed' });
    }
  });

  app.get('/api/profit/dimensions', async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const siteId = parseSiteId(query.siteId);
    if (!siteId) return reply.code(400).send({ message: 'siteId-invalid' });
    const search = typeof query.search === 'string' ? query.search : '';
    const result = await fetchDimensions(siteId, search);
    if (!result.ok) {
      // An unconfigured site has no dimensions — that is a valid, empty answer.
      return {
        status: result.status,
        detail: result.detail,
        groups: [],
        users: [],
        truncated: false,
      };
    }
    return { status: 'ok', ...result.dimensions };
  });

  app.get('/api/profit/db-config', async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const siteId = parseSiteId(query.siteId);
    if (!siteId) return reply.code(400).send({ message: 'siteId-invalid' });
    return describeDbConfig(siteId);
  });

  app.put('/api/profit/db-config', { preHandler: [mutationGuard] }, async (request, reply) => {
    const body = (request.body || {}) as Record<string, unknown>;
    const siteId = parseSiteId(body.siteId);
    if (!siteId) return reply.code(400).send({ message: 'siteId-invalid' });
    try {
      return await saveDbConfig(siteId, body.dsn);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      return reply.code(400).send({ message: message === 'invalid-dsn' ? 'invalid-dsn' : 'save-failed' });
    }
  });

  app.delete('/api/profit/db-config', { preHandler: [mutationGuard] }, async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const siteId = parseSiteId(query.siteId);
    if (!siteId) return reply.code(400).send({ message: 'siteId-invalid' });
    return clearDbConfig(siteId);
  });

  app.post('/api/profit/db-config/test', { preHandler: [mutationGuard] }, async (request, reply) => {
    const body = (request.body || {}) as Record<string, unknown>;
    const siteId = parseSiteId(body.siteId);
    if (!siteId) return reply.code(400).send({ message: 'siteId-invalid' });
    // Test the candidate DSN when supplied, otherwise the stored one.
    if (typeof body.dsn === 'string' && body.dsn.trim()) return testDsnConnection(body.dsn);
    return testDbConnection(siteId);
  });
}
