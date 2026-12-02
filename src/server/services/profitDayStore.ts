import { readAdminSnapshot, writeAdminSnapshot } from './adminSnapshotStore.js';

/**
 * Durable per-day record of the downstream platform.
 *
 * Why this exists: the downstream platform deletes `usage_logs` on its own
 * retention schedule. Once those rows are gone the day cannot be recomputed, so
 * every closed day is copied here as soon as it is seen.
 *
 * The record keeps the **group × user grain**, not a total: the operator's group
 * scope is a decision that can change, and an archived total would silently stop
 * matching a scope chosen tomorrow. With the grain kept, any scope can be restored
 * from the archive forever.
 */

export const PROFIT_DAY_NAMESPACE = 'profit-day';
const RETENTION_DAYS = 400;

export type ProfitDayGrainRow = {
  groupId: number | null;
  groupName: string;
  userId: number;
  userName: string;
  downstream: number;
  requests: number;
};

export type ProfitDayUpstreamSite = {
  siteId: number;
  siteName: string;
  amount: number | null;
  status: string;
};

export type ProfitDayRecord = {
  /** Local day in `timeZone`. */
  day: string;
  timeZone: string;
  /** Closed day with a complete grain and a known upstream total. */
  final: boolean;
  capturedAt: string;
  rows: ProfitDayGrainRow[];
  upstream: {
    amount: number | null;
    sites: ProfitDayUpstreamSite[];
  };
};

function keyFor(day: string): string {
  return day;
}

export async function readProfitDay(day: string): Promise<ProfitDayRecord | null> {
  const record = await readAdminSnapshot<ProfitDayRecord>({
    namespace: PROFIT_DAY_NAMESPACE,
    key: keyFor(day),
  });
  const payload = record?.payload;
  if (!payload || payload.day !== day || !Array.isArray(payload.rows)) return null;
  return payload;
}

export async function writeProfitDay(record: ProfitDayRecord): Promise<void> {
  const captured = new Date(record.capturedAt);
  const capturedMs = Number.isFinite(captured.getTime()) ? captured.getTime() : Date.now();
  const retainUntil = new Date(capturedMs + RETENTION_DAYS * 86_400_000).toISOString();
  await writeAdminSnapshot<ProfitDayRecord>(
    { namespace: PROFIT_DAY_NAMESPACE, key: keyFor(record.day) },
    {
      payload: record,
      generatedAt: new Date(capturedMs).toISOString(),
      expiresAt: retainUntil,
      staleUntil: retainUntil,
    },
  );
}
