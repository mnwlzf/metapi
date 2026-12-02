import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { upsertSetting } from '../db/upsertSetting.js';

/**
 * The operator's declared downstream scope.
 *
 * The downstream platform is shared with other sellers, so "which groups are
 * mine" is not a view filter — it is the definition of the revenue side. Storing
 * it means the page opens on the right numbers, and a new day is archived against
 * the same definition without re-selecting anything.
 */

const SETTING_KEY = 'profit_scope';

export type ProfitScope = {
  groupIds: number[];
  userIds: number[];
};

const EMPTY: ProfitScope = { groupIds: [], userIds: [] };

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
    return { groupIds: normalizeIds(parsed.groupIds), userIds: normalizeIds(parsed.userIds) };
  } catch {
    return EMPTY;
  }
}

export async function saveProfitScope(input: unknown): Promise<ProfitScope> {
  const raw = (input ?? {}) as Record<string, unknown>;
  const scope: ProfitScope = {
    groupIds: normalizeIds(raw.groupIds),
    userIds: normalizeIds(raw.userIds),
  };
  await upsertSetting(SETTING_KEY, scope);
  return scope;
}
