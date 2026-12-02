import { describe, expect, it } from 'vitest';
import {
  formatProxyLogTokenPair,
  formatProxyLogUseTime,
  formatTokensPerSecond,
  getProxyLogFirstTokenVariant,
  getProxyLogResponseTimeVariant,
  getProxyLogTimeVariant,
  proxyLogKeyChipColors,
  proxyLogKeyHue,
  proxyLogRetryColor,
  proxyLogTimingTextColor,
  resolveProxyLogInputTokens,
  resolveProxyLogRequestKind,
} from './proxyLogsHelpers.js';

describe('usage log cache-aware token display', () => {
  it('keeps prompt_tokens as-is when the upstream already includes the cache', () => {
    expect(resolveProxyLogInputTokens({
      promptTokens: 20000,
      cacheReadTokens: 15000,
      cacheCreationTokens: 0,
    })).toBe(20000);
  });

  it('adds the cache back when the upstream reports input without it', () => {
    // Observed production shape: prompt_tokens=3 with cache_read=50483
    // (promptTokensIncludeCache=false) — the plain prompt value is not the
    // real input size.
    expect(resolveProxyLogInputTokens({
      promptTokens: 3,
      cacheReadTokens: 50483,
      cacheCreationTokens: 181,
    })).toBe(50667);
  });

  it('falls back to the raw prompt when no cache tokens are present', () => {
    expect(resolveProxyLogInputTokens({ promptTokens: 1234 })).toBe(1234);
    expect(resolveProxyLogInputTokens({ promptTokens: null, cacheReadTokens: 0 })).toBe(0);
  });

  it('formats the merged cell as input / output', () => {
    expect(formatProxyLogTokenPair(50667, 230)).toBe('50,667 / 230');
    expect(formatProxyLogTokenPair(null, 12)).toBe('- / 12');
  });

  it('shows a dash pair for failed calls instead of 0 / --', () => {
    expect(formatProxyLogTokenPair(0, null)).toBe('- / -');
    expect(formatProxyLogTokenPair(null, null)).toBe('- / -');
    expect(formatProxyLogTokenPair(0, 0)).toBe('- / -');
  });
});

describe('timing column (sub2api thresholds)', () => {
  it('grades 首字 with sub2api firstTokenSeverity thresholds', () => {
    expect(getProxyLogFirstTokenVariant(9.9)).toBe('good');
    expect(getProxyLogFirstTokenVariant(10)).toBe('warn');
    expect(getProxyLogFirstTokenVariant(29.9)).toBe('warn');
    expect(getProxyLogFirstTokenVariant(30)).toBe('slow');
    expect(getProxyLogFirstTokenVariant(59.9)).toBe('slow');
    expect(getProxyLogFirstTokenVariant(60)).toBe('critical');
  });

  it('grades 耗时 with sub2api durationSeverity thresholds（纯墙钟，不折算吞吐）', () => {
    expect(getProxyLogTimeVariant(59.9)).toBe('good');
    expect(getProxyLogTimeVariant(60)).toBe('warn');
    expect(getProxyLogTimeVariant(179.9)).toBe('warn');
    expect(getProxyLogTimeVariant(180)).toBe('slow');
    expect(getProxyLogTimeVariant(299.9)).toBe('slow');
    expect(getProxyLogTimeVariant(300)).toBe('critical');
    // sub2api 不看吞吐量：19s 就是 good，哪怕 230 token 只跑了 12 tok/s。
    expect(getProxyLogResponseTimeVariant(19.033)).toBe('good');
    expect(getProxyLogResponseTimeVariant(65)).toBe('warn');
  });

  it('maps the four severity tiers to sub2api colours', () => {
    expect(proxyLogTimingTextColor('good')).toBe('var(--color-success)');
    expect(proxyLogTimingTextColor('warn')).toBe('var(--color-warning)');
    expect(proxyLogTimingTextColor('slow')).toBe('var(--color-caution)');
    expect(proxyLogTimingTextColor('critical')).toBe('var(--color-danger)');
  });

  it('formats the duration the same way', () => {
    expect(formatProxyLogUseTime(0.84)).toBe('840ms');
    expect(formatProxyLogUseTime(0.022)).toBe('22ms');
    expect(formatProxyLogUseTime(19.033)).toBe('19.0s');
    expect(formatProxyLogUseTime(65)).toBe('1m 5s');
    expect(formatProxyLogUseTime(Number.NaN)).toBe('--');
  });
});

describe('retry column', () => {
  it('deepens the number colour with the retry count', () => {
    expect(proxyLogRetryColor(0)).toBe('var(--color-text-secondary)');
    expect(proxyLogRetryColor(1)).toBe('var(--color-warning)');
    expect(proxyLogRetryColor(2)).toBe('color-mix(in srgb, var(--color-warning) 45%, var(--color-danger))');
    expect(proxyLogRetryColor(3)).toBe('var(--color-danger)');
    expect(proxyLogRetryColor(null)).toBe('var(--color-text-secondary)');
  });
});

describe('key chip colours', () => {
  it('derives a stable muted hue from the key name', () => {
    const first = proxyLogKeyHue('windows');
    expect(proxyLogKeyHue('windows')).toBe(first);
    expect(Array.from({ length: 24 }, (_, i) => i * 15)).toContain(first);
    // Names used in practice must not collapse onto one tint.
    const hues = new Set(['codex', 'hermes', 'wsl', 'windows', 'ubuntu'].map(proxyLogKeyHue));
    expect(hues.size).toBeGreaterThanOrEqual(4);
    expect(proxyLogKeyHue('codex')).not.toBe(proxyLogKeyHue('hermes'));
  });

  it('mixes the hue into the grey chip base', () => {
    const colors = proxyLogKeyChipColors('windows');
    expect(colors.background).toContain('var(--color-bg-subtle)');
    expect(colors.border).toContain('var(--color-border)');
    expect(colors.background).toMatch(/hsl\(\d+ 62% \d+%\) 20%/);
    expect(colors.border).toMatch(/hsl\(\d+ 58% \d+%\) 38%/);
  });
});

describe('throughput display', () => {
  it('reports completion tokens per second with the t/s unit', () => {
    // Generation speed only — a 50k cached prefix must not inflate the rate
    // (it shows up as low latency instead).
    expect(formatTokensPerSecond(2300, 10000)).toBe('230 t/s');
    expect(formatTokensPerSecond(230, 19033)).toBe('12 t/s');
  });

  it('returns null without usable tokens or latency', () => {
    expect(formatTokensPerSecond(0, 1000)).toBeNull();
    expect(formatTokensPerSecond(100, 0)).toBeNull();
    expect(formatTokensPerSecond(null, null)).toBeNull();
  });
});

describe('request kind', () => {
  it('labels a token-count call from the recorded downstream path', () => {
    expect(resolveProxyLogRequestKind('/v1/messages/count_tokens')).toBe('count_tokens');
    expect(resolveProxyLogRequestKind('/v1/messages/count_tokens?beta=true')).toBe('count_tokens');
    expect(resolveProxyLogRequestKind(' /v1/Messages/Count_Tokens ')).toBe('count_tokens');
  });

  it('leaves generation requests unlabelled', () => {
    expect(resolveProxyLogRequestKind('/v1/messages')).toBeNull();
    expect(resolveProxyLogRequestKind('/v1/chat/completions')).toBeNull();
    expect(resolveProxyLogRequestKind('/v1/responses')).toBeNull();
    expect(resolveProxyLogRequestKind('')).toBeNull();
    expect(resolveProxyLogRequestKind(null)).toBeNull();
    expect(resolveProxyLogRequestKind(undefined)).toBeNull();
  });
});
