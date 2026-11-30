import { inArray, sql } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { getAllBrandNames, getBrand } from '../shared/modelBrand.js';

const OTHER_BRAND = 'other';
const BRAND_LABELS: Record<string, string> = {
  Moonshot: 'Kimi / Moonshot',
  Google: 'Gemini / Google',
  Anthropic: 'Claude / Anthropic',
};

export function normalizeProxyLogBrand(raw?: string): string | null {
  const value = raw?.trim().toLowerCase();
  if (!value) return null;
  if (value === OTHER_BRAND) return OTHER_BRAND;
  return getAllBrandNames().find((name) => name.toLowerCase() === value) ?? null;
}

export function getProxyLogBrand(model: string): string {
  return getBrand(model)?.name ?? OTHER_BRAND;
}

export function buildProxyLogBrandOptions(models: string[]) {
  return [...new Set(models.map(getProxyLogBrand))]
    .map((value) => ({
      value,
      label: value === OTHER_BRAND ? '其他 / 未识别' : (BRAND_LABELS[value] ?? value),
    }))
    .sort((left, right) => left.label.localeCompare(right.label, 'zh-CN'));
}

// Match the same effective model used by the exact-model filter. Resolve brands
// once per distinct model, then let SQL filter BEFORE pagination and aggregation.
// This reuses the brand registry without translating its regex rules into SQL
// with different semantics across SQLite, MySQL and Postgres.
export async function buildProxyLogBrandCondition(raw?: string) {
  const brand = normalizeProxyLogBrand(raw);
  if (!brand) return null;
  const effectiveModel = sql<string>`coalesce(nullif(${schema.proxyLogs.modelActual}, ''), ${schema.proxyLogs.modelRequested}, '')`;
  const rows = await db.selectDistinct({ model: effectiveModel }).from(schema.proxyLogs).all();
  const models = rows.map((row) => row.model).filter((model) => getProxyLogBrand(model) === brand);
  return models.length > 0 ? inArray(effectiveModel, models) : sql<boolean>`1 = 0`;
}
