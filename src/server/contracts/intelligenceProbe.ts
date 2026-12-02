import { z } from 'zod';

export const INTELLIGENCE_RETENTION_MS = 7 * 24 * 60 * 60_000;

const hours = z.number().finite().min(1 / 60).max(8760);
const rate = z.number().finite().min(0).nullable();
export const intelligenceSettingsSchema = z.object({
  scheduled: z.boolean().default(false),
  automatic: z.boolean().default(false),
  model: z.string().trim().max(200).default(''),
  intervalHours: hours.default(24),
  maxAttempts: z.number().int().min(1).max(10).default(3),
  disableOnFailure: z.boolean().default(false),
  minRate: rate.default(null),
  maxRate: rate.default(null),
  reasoningEffort: z.enum(['low', 'medium', 'high']).default('low'),
  sites: z.record(z.string().regex(/^\d+$/), z.object({ intervalHours: hours.nullable() })).default({}),
}).strict().refine((value) => value.minRate === null || value.maxRate === null || value.minRate <= value.maxRate, {
  message: '倍率下限不能大于上限', path: ['maxRate'],
});
export const intelligenceKeySchema = z.object({
  mode: z.enum(['force', 'auto', 'exclude']),
  model: z.string().trim().max(200).nullable(),
}).strict();
export const intelligenceRunSchema = z.object({
  keyIds: z.array(z.string().regex(/^(token|account):[1-9]\d*$/)).min(1).max(1000).optional(),
}).strict();
export type IntelligenceSettings = z.infer<typeof intelligenceSettingsSchema>;
export type IntelligenceKeyPolicy = z.infer<typeof intelligenceKeySchema>;
export type IntelligenceQuality = 'normal' | 'degraded' | 'unknown' | 'error';
export type IntelligenceTarget = {
  id: string; siteId: number; siteName: string; accountId: number; tokenId: number | null;
  keyName: string; keyMasked: string; group: string | null; rate: number | null;
  models: string[]; model: string; policy: IntelligenceKeyPolicy;
  manualDisabled: boolean; blocked: boolean; eligible: boolean; reason: string;
  intervalHours: number; lastRunAt: string | null; nextRunAt: string | null;
  lastQuality: string | null; lastReason: string | null; lastModel: string | null;
  running: boolean; queued: boolean;
};
export type IntelligenceLog = {
  id: string; runId: string; keyId: string; siteName: string; keyName: string;
  siteId: number | null; accountId: number | null; tokenId: number | null;
  model: string; rate: number | null; attempt: number; status: string; reason: string | null;
  startedAt: string; finishedAt: string | null; expiresAt: string; hasHtml: boolean;
};
