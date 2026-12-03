import { createHash } from 'node:crypto';
import type { ProfitOverview } from '../shared/profit.js';

export const PROFIT_REPORT_VERSION = 1;
export const profitDigest = (payload: string) => createHash('sha256').update(payload).digest('hex');
export function profitArchiveDigest(row: {
  day: string; version: number; timeZone: string; archivedAt: string; note: string;
  revenue: number; upstream: number; profit: number; payload: string;
}): string {
  return profitDigest(JSON.stringify({ day: row.day, version: row.version, timeZone: row.timeZone,
    archivedAt: row.archivedAt, note: row.note, revenue: row.revenue, upstream: row.upstream,
    profit: row.profit, payload: row.payload }));
}

/** Observation timestamps/cache provenance can change without changing a report. */
export function profitReportRevision(report: ProfitOverview): string {
  return profitDigest(JSON.stringify({
    day: report.day, timeZone: report.timeZone,
    upstream: report.upstream.sites.map(({ siteId, siteName, amount, status }) => ({ siteId, siteName, amount, status })),
    downstream: {
      amount: report.downstream.amount, requests: report.downstream.requests,
      excluded: report.downstream.excluded, excludedByGroup: report.downstream.excludedByGroup,
      excludedByUser: report.downstream.excludedByUser,
    },
    profit: report.profit, groups: report.groups, users: report.users,
    filters: report.filters, analytics: report.analytics,
  }));
}

export function canArchiveProfit(report: ProfitOverview): boolean {
  return report.mode === 'settled' && report.filters.groupIds.length > 0
    && report.downstream.configured && report.downstream.status !== 'error'
    && report.downstream.amount !== null && Number.isFinite(report.downstream.amount)
    && report.profit.amount !== null && Number.isFinite(report.profit.amount)
    && report.upstream.amount !== null && Number.isFinite(report.upstream.amount)
    && report.upstream.sites.length > 0
    && report.upstream.sites.every((site) => site.status === 'settled' && site.amount !== null && Number.isFinite(site.amount));
}
