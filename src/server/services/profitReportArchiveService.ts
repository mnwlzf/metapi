import type { ProfitOverview } from '../shared/profit.js';
import { getProfitOverview } from './profitService.js';
import { insertProfitReportArchive, readProfitReportArchive } from './profitReportArchiveStore.js';
import { canArchiveProfit, profitArchiveDigest, PROFIT_REPORT_VERSION } from './profitReportSnapshot.js';
import { shiftUsageDay, usageDay } from './usageCollectionPolicy.js';
import { getUsageCollectionConfig } from './usageCollectionStore.js';

export class ProfitArchiveError extends Error {
  constructor(message: string, public statusCode = 400) { super(message); }
}

export async function archiveProfitReport(input: unknown): Promise<ProfitOverview> {
  const body = (input ?? {}) as Record<string, unknown>;
  const day = typeof body.day === 'string' ? body.day : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || shiftUsageDay(day, 0) !== day) {
    throw new ProfitArchiveError('请选择有效的历史日期。');
  }
  const existing = await readProfitReportArchive(day);
  if (existing) return existing;
  const config = await getUsageCollectionConfig();
  if (day >= usageDay(new Date(), config.timeZone || 'Asia/Shanghai')) {
    throw new ProfitArchiveError('只能归档已结束的日期。');
  }
  const report = await getProfitOverview({ mode: 'settled', day,
    groupIds: Array.isArray(body.groupIds) ? body.groupIds as number[] : undefined,
    exclusions: Array.isArray(body.exclusions) ? body.exclusions as ProfitOverview['filters']['exclusions'] : undefined });
  if (report.day !== day || day >= usageDay(new Date(), report.timeZone)) {
    throw new ProfitArchiveError('只能归档已结束的日期。');
  }
  if (!canArchiveProfit(report)) throw new ProfitArchiveError('数据尚不完整，请确认上下游数据及归属分组后再归档。');
  if (typeof body.revision !== 'string' || report.revision !== body.revision) {
    throw new ProfitArchiveError('数据或核算规则已变化，请刷新并重新核对后归档。', 409);
  }
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (note.length > 500) throw new ProfitArchiveError('归档备注最多 500 字。');
  const payload = JSON.stringify(report);
  const row = { day, version: PROFIT_REPORT_VERSION, timeZone: report.timeZone,
    archivedAt: new Date().toISOString(), note, revenue: report.downstream.amount!,
    upstream: report.upstream.amount!, profit: report.profit.amount!, payload, digest: '' };
  row.digest = profitArchiveDigest(row);
  await insertProfitReportArchive(row);
  return (await readProfitReportArchive(day))!;
}
