/**
 * Listing-probe candidates for `GET /v1beta/models`.
 *
 * Kept as a leaf module (no DB, no router) so it can be unit-tested and so the
 * rule "probe what the deployment actually serves" lives in one place instead
 * of being inlined into the surface.
 */

/**
 * Legacy probe names, kept as a fallback.
 *
 * They only cover gemini-1.x/2.x, which is why they are no longer the primary
 * source: a deployment whose routes were all gemini-3.x/4.x had no candidate at
 * all and model listing answered `503 No available channels for Gemini models`
 * even though the key served Gemini models fine.
 */
export const GEMINI_MODEL_PROBES = [
  'gemini-2.5-flash',
  'gemini-2.0-flash',
  'gemini-1.5-flash',
  'gemini-pro',
];

/** Route model names never carry the `models/` prefix that Gemini clients use. */
export function normalizeGeminiModelName(raw: string): string {
  return String(raw || '').trim().replace(/^models\//i, '');
}

export function isGeminiModelName(modelName: string): boolean {
  return normalizeGeminiModelName(modelName).toLowerCase().startsWith('gemini');
}

/**
 * Cheapest/most widely published first: `flash-lite` < `flash` < `pro`/other.
 * A listing probe should not squat on an expensive model just because its name
 * sorts first alphabetically.
 */
export function geminiProbePriority(modelName: string): number {
  const normalized = modelName.toLowerCase();
  if (normalized.includes('flash-lite')) return 0;
  if (normalized.includes('flash')) return 1;
  if (normalized.includes('pro')) return 2;
  return 3;
}

/**
 * Order probe candidates: models the deployment actually exposes first (so the
 * probe can find a channel), then the legacy static list (so older pools and
 * pools that temporarily stop supplying a model keep working).
 */
export function buildGeminiProbeCandidates(availableModels: string[]): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const name = normalizeGeminiModelName(raw);
    if (!name) return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    ordered.push(name);
  };

  const accessible = Array.from(new Set(
    (Array.isArray(availableModels) ? availableModels : [])
      .map(normalizeGeminiModelName)
      .filter(isGeminiModelName),
  )).sort((left, right) => (
    geminiProbePriority(left) - geminiProbePriority(right) || left.localeCompare(right)
  ));
  accessible.forEach(push);
  GEMINI_MODEL_PROBES.forEach(push);
  return ordered;
}