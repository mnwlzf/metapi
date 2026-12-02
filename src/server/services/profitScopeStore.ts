import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { upsertSetting } from '../db/upsertSetting.js';

/**
 * The operator's declared downstream scope.
 *
 * The downstream platform is shared with other sellers, so "which groups are
 * mine" is not a view filter — it is the definition of the revenue side. The user
 * list is an **exclusion** list: inside the claimed groups every user counts
 * except those named here, which is how the operator's own account (usage that
 * costs nothing and must not be booked as revenue) stays out.
 *
 * Storing it means the page opens on the right numbers and a new day is archived
 * against the same definition without re-selecting anything.
 */

const SETTING_KEY = 'profit_scope';

export type ProfitScope = {
  groupIds: number[];
  excludeUserIds: number[];
};

const EMPTY: ProfitScope = { groupIds: [], excludeUserIds: [] };

function normalizeIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<number>();
  for (const item of value) {
    const parsed = typeof item === 'number' ? item : Number(item);
    if (Number.isSafeInteger(parsed) && parsed > 0) seen.add(parsed);
  }
  return [...seen].sort((left, right) => left - right);
}

export async function readProfitScope(): Promise<ProfitScope> {
  const row = await db
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(eq(schema.settings.key, SETTING_KEY))
    .get();
  if (!row?.value) return EMPTY;
  try {
    const parsed = JSON.parse(row.value) as Record<string, unknown>;
    return {
      groupIds: normalizeIds(parsed.groupIds),
      // `userIds` is the pre-exclusion key; treat it as an exclusion list so an
      // already-saved scope keeps behaving the same way after the rename.
      excludeUserIds: normalizeIds(parsed.excludeUserIds ?? parsed.userIds),
    };
  } catch {
    return EMPTY;
  }
}

export async function saveProfitScope(input: unknown): Promise<ProfitScope> {
  const raw = (input ?? {}) as Record<string, unknown>;
  const scope: ProfitScope = {
    groupIds: normalizeIds(raw.groupIds),
    excludeUserIds: normalizeIds(raw.excludeUserIds ?? raw.userIds),
  };
  await upsertSetting(SETTING_KEY, scope);
  return scope;
}
