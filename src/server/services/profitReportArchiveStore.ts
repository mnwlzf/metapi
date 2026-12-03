import { desc, eq, sql } from 'drizzle-orm';
import { db, runtimeDbDialect, schema } from '../db/index.js';
import type { ProfitArchiveSummary, ProfitOverview } from '../shared/profit.js';
import { canArchiveProfit, profitArchiveDigest, PROFIT_REPORT_VERSION } from './profitReportSnapshot.js';

export type ProfitArchiveRow = typeof schema.profitReportArchives.$inferSelect;

/** Corruption is reported, never silently deleted or replaced with live figures. */
export function decodeProfitArchive(row: ProfitArchiveRow): ProfitOverview {
  try {
    if (row.version !== PROFIT_REPORT_VERSION || profitArchiveDigest(row) !== row.digest) throw new Error();
    const report = JSON.parse(row.payload) as ProfitOverview;
    if (report.day !== row.day || report.timeZone !== row.timeZone || !canArchiveProfit(report)
      || report.downstream.amount !== row.revenue || report.upstream.amount !== row.upstream
      || report.profit.amount !== row.profit || !Array.isArray(report.groups) || !Array.isArray(report.users)
      || !Array.isArray(report.notices) || !Array.isArray(report.filters.exclusions)
      || !Array.isArray(report.filters.excludedGroupIds)) throw new Error();
    return { ...report, archive: { archivedAt: row.archivedAt, note: row.note, version: row.version, digest: row.digest } };
  } catch {
    throw new Error(`归档 ${row.day} 完整性校验失败，请从备份恢复；原记录已保留。`);
  }
}

export async function readProfitReportArchive(day: string): Promise<ProfitOverview | null> {
  const row = await db.select().from(schema.profitReportArchives).where(eq(schema.profitReportArchives.day, day)).get();
  return row ? decodeProfitArchive(row) : null;
}

/** First writer wins across requests and restore operations; no update/delete API. */
export async function insertProfitReportArchive(row: ProfitArchiveRow, target: typeof db = db): Promise<void> {
  decodeProfitArchive(row);
  const statement = target.insert(schema.profitReportArchives).values(row) as any;
  if (runtimeDbDialect === 'mysql') {
    await statement.onDuplicateKeyUpdate({ set: { day: sql`${schema.profitReportArchives.day}` } }).run();
  } else {
    await statement.onConflictDoNothing({ target: schema.profitReportArchives.day }).run();
  }
}

export async function listProfitReportArchives(input: { page?: number; month?: string } = {}): Promise<{
  items: ProfitArchiveSummary[]; total: number; page: number; pageSize: number;
}> {
  const pageSize = 20;
  const page = Number.isSafeInteger(input.page) && input.page! > 0 ? Math.min(input.page!, 100_000) : 1;
  const month = /^\d{4}-\d{2}$/.test(input.month ?? '') ? input.month : undefined;
  const where = month ? sql`${schema.profitReportArchives.day} like ${`${month}-%`}` : undefined;
  const [rows, count] = await Promise.all([
    db.select().from(schema.profitReportArchives).where(where)
      .orderBy(desc(schema.profitReportArchives.day)).limit(pageSize).offset((page - 1) * pageSize).all(),
    db.select({ total: sql<number>`count(*)` }).from(schema.profitReportArchives).where(where).get(),
  ]);
  const items = rows.map((row) => {
    decodeProfitArchive(row);
    return { day: row.day, timeZone: row.timeZone, archivedAt: row.archivedAt, note: row.note,
      revenue: row.revenue, upstream: row.upstream, profit: row.profit };
  });
  return { items, total: Number(count?.total ?? 0), page, pageSize };
}
