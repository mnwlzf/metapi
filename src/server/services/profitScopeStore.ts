import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { upsertSetting } from '../db/upsertSetting.js';
import type { ProfitExclusion } from '../shared/profit.js';

/**
 * The operator's declared downstream scope.
 *
 * The downstream platform is shared with other sellers, so "which groups are
 * mine" is not a view filter — it is the definition of the revenue side.
 *
 * Exclusions are **group × user** pairs, not a user list: an account can be the
 * operator's own inside one group (usage that costs nothing and must not be
 * booked as revenue) while still being a paying customer in another group. A
 * plain user list cannot express that.
 *
 * Storing the scope means the page opens on the right numbers and a new day is
 * interpreted against the same definition without re-selecting anything.
 */

const SETTING_KEY = 'profit_scope';

export type ProfitScope = {
  groupIds: number[];
  exclusions: ProfitExclusion[];
  excludedGroupIds: number[];
};

const EMPTY: ProfitScope = { groupIds: [], exclusions: [], excludedGroupIds: [] };

function toId(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function normalizeIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<number>();
  for (const item of value) {
    const id = toId(item);
    if (id !== null) seen.add(id);
  }
  return [...seen].sort((left, right) => left - right);
}

/** Accepts `{groupId, userId}` objects and tolerates a `"7:9"` string form. */
function normalizeExclusions(value: unknown): ProfitExclusion[] {
  if (!Array.isArray(value)) return [];
  const seen = new Map<string, ProfitExclusion>();
  for (const item of value) {
    let groupId: number | null = null;
    let userId: number | null = null;
    if (typeof item === 'string') {
      const [left, right] = item.split(':');
      groupId = toId(left);
      userId = toId(right);
    } else if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>;
      groupId = toId(record.groupId);
      userId = toId(record.userId);
    }
    if (groupId === null || userId === null) continue;
    seen.set(`${groupId}:${userId}`, { groupId, userId });
  }
  return [...seen.values()].sort((left, right) => (
    left.groupId - right.groupId || left.userId - right.userId
  ));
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
      // A legacy user-only exclusion list cannot be mapped to pairs without the
      // groups it applied to, so it is dropped: silence beats a guessed scope.
      exclusions: normalizeExclusions(parsed.exclusions),
      excludedGroupIds: normalizeIds(parsed.excludedGroupIds),
    };
  } catch {
    return EMPTY;
  }
}

export async function saveProfitScope(input: unknown): Promise<ProfitScope> {
  const raw = (input ?? {}) as Record<string, unknown>;
  const current = await readProfitScope();
  const scope: ProfitScope = {
    groupIds: normalizeIds(raw.groupIds),
    exclusions: normalizeExclusions(raw.exclusions),
    // Older clients and the ownership picker do not edit whole-group rules.
    excludedGroupIds: raw.excludedGroupIds === undefined ? current.excludedGroupIds : normalizeIds(raw.excludedGroupIds),
  };
  await upsertSetting(SETTING_KEY, scope);
  return scope;
}

/**
 * Replace exclusion pairs and optionally whole-group rules.
 *
 * The exclusion config page has no opinion about which groups are ours, and it
 * must never be able to clear that decision: reading first makes the two writers
 * (this page and the profit workspace) preserve the other page's group rules.
 */
export async function saveProfitExclusions(input: unknown, excludedGroupIds?: unknown): Promise<ProfitScope> {
  const current = await readProfitScope();
  const scope: ProfitScope = {
    groupIds: current.groupIds,
    exclusions: normalizeExclusions(input),
    excludedGroupIds: excludedGroupIds === undefined ? current.excludedGroupIds : normalizeIds(excludedGroupIds),
  };
  await upsertSetting(SETTING_KEY, scope);
  return scope;
}
