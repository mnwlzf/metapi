import { describe, expect, it } from 'vitest';
import { buildGeminiProbeCandidates } from './geminiProbeCandidates.js';

/**
 * `GET /v1beta/models` names no model, so the surface has to pick a channel by
 * probing model names. That probe list used to be four hard-coded gemini-1.x/2.x
 * names, which made the endpoint answer `503 No available channels for Gemini
 * models` on any deployment whose routes were all gemini-3.x/4.x — even though
 * the key served those models fine. These tests pin the ordering that fixes it.
 */
describe('buildGeminiProbeCandidates', () => {
  it('probes the models the deployment actually serves before the static fallback', () => {
    const candidates = buildGeminiProbeCandidates([
      'gemini-4-argon',
      'gemini-3.8-flash',
      'gemini-3.5-flash-lite',
      'deepseek-v4.1-flash',
      'gpt-6.1-sol',
    ]);

    // Only gemini-* survive; cheaper/faster tiers are tried first.
    expect(candidates.slice(0, 3)).toEqual([
      'gemini-3.5-flash-lite',
      'gemini-3.8-flash',
      'gemini-4-argon',
    ]);
    // The legacy list stays as a fallback for older pools.
    expect(candidates).toContain('gemini-2.5-flash');
    // Non-Gemini routes must never be used as a listing probe.
    expect(candidates).not.toContain('deepseek-v4.1-flash');
    expect(candidates).not.toContain('gpt-6.1-sol');
  });

  it('normalizes the models/ prefix and de-duplicates case-insensitively', () => {
    const candidates = buildGeminiProbeCandidates([
      'models/gemini-4-neon',
      'Gemini-4-Neon',
      'gemini-2.5-flash',
    ]);

    // Tier ordering still wins over the input order: flash before an unclassified name.
    expect(candidates[0]).toBe('gemini-2.5-flash');
    expect(candidates[1]).toBe('gemini-4-neon');
    // `models/` prefix stripped, and the two spellings collapse into one entry.
    expect(candidates.every((name) => !name.toLowerCase().startsWith('models/'))).toBe(true);
    expect(candidates.filter((name) => name.toLowerCase() === 'gemini-4-neon')).toHaveLength(1);
    // A route name that already existed in the static list is not repeated.
    expect(candidates.filter((name) => name.toLowerCase() === 'gemini-2.5-flash')).toHaveLength(1);
  });

  it('falls back to the static list when no Gemini route is exposed', () => {
    expect(buildGeminiProbeCandidates(['gpt-6.1-sol'])).toEqual([
      'gemini-2.5-flash',
      'gemini-2.0-flash',
      'gemini-1.5-flash',
      'gemini-pro',
    ]);
    expect(buildGeminiProbeCandidates([])).toEqual([
      'gemini-2.5-flash',
      'gemini-2.0-flash',
      'gemini-1.5-flash',
      'gemini-pro',
    ]);
  });
});