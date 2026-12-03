import type { FastifyInstance } from 'fastify';
import { createRateLimitGuard } from '../../middleware/requestRateLimit.js';
import { fetchDimensions } from '../../services/downstreamUsageService.js';
import { readExclusionWorkspace } from '../../services/profitExclusionService.js';
import { getProfitOverview } from '../../services/profitService.js';
import { archiveProfitReport, ProfitArchiveError } from '../../services/profitReportArchiveService.js';
import { listProfitReportArchives, readProfitReportArchive } from '../../services/profitReportArchiveStore.js';
import { readProfitScope, saveProfitExclusions, saveProfitScope } from '../../services/profitScopeStore.js';
import {
  clearDbConfig,
  describeDbConfig,
  saveDbConfig,
  testDbConnection,
  testDbFields,
  testDsnConnection,
} from '../../services/sub2apiReadOnlyDb.js';
import type { ProfitMode } from '../../shared/profit.js';

/**
 * HTTP adapter for the profit workspace. Every handler here delegates: the
 * invariants live in `profitService` and `sub2apiReadOnlyDb`.
 *
 * The downstream side is a single platform, so the connection endpoints carry no
 * site id. "Not configured yet" is a normal answer, not an error: the database
 * endpoints always return 200 with an explicit status so a fresh install renders an
 * empty state instead of a failed request.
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

/** `groupId:userId,groupId:userId` — exclusions are per group × user pair. */
function parseExclusions(value: unknown): { groupId: number; userId: number }[] {
  const raw = Array.isArray(value) ? value : [value];
  const pairs = new Map<string, { groupId: number; userId: number }>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    for (const part of item.split(',')) {
      const [left, right] = part.split(':');
      const groupId = Number(left);
      const userId = Number(right);
      if (!Number.isSafeInteger(groupId) || groupId <= 0) continue;
      if (!Number.isSafeInteger(userId) || userId <= 0) continue;
      pairs.set(`${groupId}:${userId}`, { groupId, userId });
    }
  }
  return [...pairs.values()];
}

export async function profitRoutes(app: FastifyInstance) {
  const mutationGuard = createRateLimitGuard({ bucket: 'profit-mutations', max: 20, windowMs: 60_000 });

  app.get('/api/profit/archives', async (request) => {
    const query = request.query as Record<string, unknown>;
    return listProfitReportArchives({ page: Number(query.page), month: typeof query.month === 'string' ? query.month : undefined });
  });
  app.get<{ Params: { day: string } }>('/api/profit/archives/:day', async (request, reply) => {
    const report = await readProfitReportArchive(request.params.day);
    if (!report) return reply.code(404).send({ message: '未找到该日归档。' });
    return report;
  });
  app.post('/api/profit/archives', { preHandler: [mutationGuard] }, async (request, reply) => {
    try { return await archiveProfitReport(request.body); }
    catch (error) {
      return reply.code(error instanceof ProfitArchiveError ? error.statusCode : 500)
        .send({ message: error instanceof Error ? error.message : '归档失败。' });
    }
  });

  app.get('/api/profit/overview', async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const mode: ProfitMode = query.mode === 'settled' ? 'settled' : 'today';
    try {
      return await getProfitOverview({
        mode,
        day: typeof query.day === 'string' ? query.day : undefined,
        groupIds: parseIds(query.groupIds),
        // Absent means "use the saved exclusions"; only an explicit list overrides
        // them, so the standing config is never lost by simply opening a link.
        exclusions: typeof query.excludePairs === 'string' ? parseExclusions(query.excludePairs) : undefined,
      });
    } catch (error) {
      return reply.code(500).send({ message: error instanceof Error ? error.message : 'profit-overview-failed' });
    }
  });

  app.get('/api/profit/dimensions', async (request) => {
    const query = request.query as Record<string, unknown>;
    const search = typeof query.search === 'string' ? query.search : '';
    const result = await fetchDimensions(search);
    if (!result.ok) {
      // An unconfigured platform has no dimensions — that is a valid, empty answer.
      return { status: result.status, detail: result.detail, groups: [], users: [], truncated: false };
    }
    return { status: 'ok', ...result.dimensions };
  });

  app.get('/api/profit/db-config', async () => describeDbConfig());

  app.get('/api/profit/scope', async () => readProfitScope());

  app.put('/api/profit/scope', { preHandler: [mutationGuard] }, async (request) => saveProfitScope(request.body));

  // Exclusion config page: the catalog (all groups, all users) plus the saved
  // pairs. `search` narrows the user list without changing which pairs are saved.
  app.get('/api/profit/exclusions', async (request) => {
    const query = request.query as Record<string, unknown>;
    return readExclusionWorkspace(typeof query.search === 'string' ? query.search : '');
  });

  /**
   * Writes exclusions only. The claimed groups are owned by the profit page and
   * are passed through untouched, so editing exclusions cannot drop them.
   */
  app.put('/api/profit/exclusions', { preHandler: [mutationGuard] }, async (request) => {
    const body = request.body as unknown;
    const pairs = Array.isArray(body) ? body : (body as Record<string, unknown> | null)?.exclusions;
    const groupIds = Array.isArray(body) ? undefined : (body as Record<string, unknown> | null)?.excludedGroupIds;
    return saveProfitExclusions(pairs, groupIds);
  });

  app.put('/api/profit/db-config', { preHandler: [mutationGuard] }, async (request, reply) => {
    const body = (request.body || {}) as Record<string, unknown>;
    try {
      // The service owns DSN assembly, so it receives the whole body: either a
      // full `dsn` or the five form fields.
      return await saveDbConfig(body);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      return reply.code(400).send({ message: message === 'invalid-dsn' ? 'invalid-dsn' : 'save-failed' });
    }
  });

  app.delete('/api/profit/db-config', { preHandler: [mutationGuard] }, async () => clearDbConfig());

  app.post('/api/profit/db-config/test', { preHandler: [mutationGuard] }, async (request) => {
    const body = (request.body || {}) as Record<string, unknown>;
    // A full connection string wins; otherwise test the form fields, falling back
    // to the stored config when nothing was entered.
    if (typeof body.dsn === 'string' && body.dsn.trim()) return testDsnConnection(body.dsn);
    if (body.host || body.database || body.user) return testDbFields(body);
    return testDbConnection();
  });
}
