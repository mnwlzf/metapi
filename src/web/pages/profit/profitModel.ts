import type { ProfitMode } from '../../../server/shared/profit.js';

export type ProfitTab = 'today' | 'settled' | 'groups' | 'users' | 'connection';

export const PROFIT_TABS: ProfitTab[] = ['today', 'settled', 'groups', 'users', 'connection'];

export function parseProfitTab(value: string | null): ProfitTab {
  return PROFIT_TABS.includes(value as ProfitTab) ? (value as ProfitTab) : 'today';
}

/** Tabs that render money figures and therefore honour the filter bar. */
export function tabUsesFilters(tab: ProfitTab): boolean {
  return tab !== 'connection';
}

export function tabMode(tab: ProfitTab): ProfitMode {
  return tab === 'settled' ? 'settled' : 'today';
}

export function money(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 0 : abs >= 1 ? 2 : 4;
  const formatted = abs.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${value < 0 ? '-' : ''}$${formatted}`;
}

export function percent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

export function count(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US');
}

export function share(value: number, total: number | null): string {
  if (!total || total <= 0) return '—';
  return percent(value / total);
}

export type Tone = 'success' | 'warning' | 'error' | 'muted';

export function profitTone(amount: number | null): Tone {
  if (amount === null) return 'muted';
  if (amount < 0) return 'error';
  if (amount === 0) return 'muted';
  return 'success';
}

export function statusTone(status: string): Tone {
  if (status === 'settled' || status === 'ok') return 'success';
  if (status === 'in-day') return 'warning';
  if (status === 'error' || status === 'unsupported') return 'error';
  return 'muted';
}

export function joinIds(ids: number[]): string {
  return ids.join(',');
}

/** URL form of exclusions: `groupId:userId,groupId:userId`. */
export function parsePairs(value: string | null | undefined): Array<{ groupId: number; userId: number }> {
  if (!value) return [];
  const seen = new Map<string, { groupId: number; userId: number }>();
  for (const part of value.split(',')) {
    const [left, right] = part.split(':');
    const groupId = Number(left);
    const userId = Number(right);
    if (!Number.isSafeInteger(groupId) || groupId <= 0) continue;
    if (!Number.isSafeInteger(userId) || userId <= 0) continue;
    seen.set(`${groupId}:${userId}`, { groupId, userId });
  }
  return [...seen.values()];
}

export function joinPairs(pairs: Array<{ groupId: number; userId: number }>): string {
  return pairs.map((pair) => `${pair.groupId}:${pair.userId}`).join(',');
}

export function parseIds(value: string | null | undefined): number[] {
  if (!value) return [];
  const seen = new Set<number>();
  for (const part of value.split(',')) {
    const parsed = Number(part.trim());
    if (Number.isSafeInteger(parsed) && parsed > 0) seen.add(parsed);
  }
  return [...seen].sort((left, right) => left - right);
}

export function toggleId(ids: number[], id: number): number[] {
  return ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id].sort((left, right) => left - right);
}

/** `YYYY-MM-DD` for "now" in an IANA zone, without pulling in a date library. */
export function dayInZone(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

export function shiftDay(day: string, offset: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function when(value: string | null | undefined): string {
  if (!value) return '—';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return '—';
  const diff = Date.now() - parsed;
  if (diff < 60_000) return `${Math.max(1, Math.round(diff / 1000))}s`;
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h`;
  return `${Math.round(diff / 86_400_000)}d`;
}
