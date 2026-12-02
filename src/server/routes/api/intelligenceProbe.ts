import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { intelligenceRunSchema } from '../../contracts/intelligenceProbe.js';
import {
  cancelIntelligenceTests, getIntelligenceLog, getIntelligenceOverview, listIntelligenceLogs,
  queueIntelligenceTests, saveIntelligenceKey, saveIntelligenceSettings,
} from '../../services/intelligenceProbeService.js';

const logQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  siteId: z.coerce.number().int().positive().optional(),
  keyId: z.string().regex(/^(token|account):[1-9]\d*$/).optional(),
  status: z.enum(['normal', 'degraded', 'unknown', 'error', 'running']).optional(),
});

export async function intelligenceProbeRoutes(app: FastifyInstance) {
  app.get('/api/intelligence-probe', getIntelligenceOverview);
  app.put('/api/intelligence-probe/settings', async (request, reply) => {
    try { return { settings: await saveIntelligenceSettings(request.body) }; }
    catch (error) { return reply.code(400).send({ message: error instanceof Error ? error.message : '无效设置' }); }
  });
  app.put<{ Params: { id: string } }>('/api/intelligence-probe/keys/:id', async (request, reply) => {
    try { return await saveIntelligenceKey(request.params.id, request.body); }
    catch (error) { return reply.code(400).send({ message: error instanceof Error ? error.message : '无效 Key 配置' }); }
  });
  app.post('/api/intelligence-probe/run', async (request, reply) => {
    const parsed = intelligenceRunSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ message: '无效的 Key 列表' });
    return reply.code(202).send(await queueIntelligenceTests(parsed.data.keyIds));
  });
  app.post('/api/intelligence-probe/cancel', cancelIntelligenceTests);
  app.get('/api/intelligence-probe/logs', async (request, reply) => {
    const parsed = logQuery.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ message: '无效的查询条件' });
    return listIntelligenceLogs(parsed.data);
  });
  app.get<{ Params: { id: string } }>('/api/intelligence-probe/logs/:id', async (request, reply) => {
    const log = await getIntelligenceLog(request.params.id);
    return log ?? reply.code(404).send({ message: '检测记录不存在或已超过 7 天保留期' });
  });
}
