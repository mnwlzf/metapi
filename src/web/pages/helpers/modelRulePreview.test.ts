import { describe, expect, it } from 'vitest';
import { previewModelRuleMatches, splitModelRuleLines } from './modelRulePreview.js';

const MODELS = ['deepseek-v4-pro', 'deepseek-v4.1-flash', 'gpt-6.1-sol'];

describe('model rule preview', () => {
  it('splits one rule per line and drops blanks', () => {
    expect(splitModelRuleLines(' re:^deepseek-.*$\n\n  gpt-*\r\n')).toEqual([
      're:^deepseek-.*$',
      'gpt-*',
    ]);
  });

  it('matches regex rules and wildcard rules', () => {
    expect(previewModelRuleMatches(MODELS, ['re:^deepseek-.*$']).matched).toEqual([
      'deepseek-v4-pro',
      'deepseek-v4.1-flash',
    ]);
    expect(previewModelRuleMatches(MODELS, ['gpt-*']).matched).toEqual(['gpt-6.1-sol']);
    expect(previewModelRuleMatches(MODELS, ['deepseek-v4.1-flash']).matched).toEqual([
      'deepseek-v4.1-flash',
    ]);
  });

  it('shows a bare regex as matching nothing, mirroring runtime behaviour', () => {
    const result = previewModelRuleMatches(MODELS, ['^deepseek-.*$']);
    expect(result.matched).toEqual([]);
    expect(result.invalid).toEqual([]);
  });

  it('reports invalid or unsupported regex rules', () => {
    const broken = previewModelRuleMatches(MODELS, ['re:[']);
    expect(broken.invalid).toHaveLength(1);
    expect(broken.invalid[0].rule).toBe('re:[');
    expect(broken.invalid[0].reason.length).toBeGreaterThan(0);

    const unsafe = previewModelRuleMatches(MODELS, ['re:(?=deepseek)']);
    expect(unsafe.invalid).toHaveLength(1);
    expect(unsafe.invalid[0].reason).toContain('安全');
  });

  it('keeps the valid rules working when one rule is invalid', () => {
    const result = previewModelRuleMatches(MODELS, ['re:[', 'gpt-*']);
    expect(result.invalid).toHaveLength(1);
    expect(result.matched).toEqual(['gpt-6.1-sol']);
  });

  it('flags rules longer than 256 characters', () => {
    const result = previewModelRuleMatches(MODELS, ['x'.repeat(257)]);
    expect(result.invalid).toHaveLength(1);
    expect(result.invalid[0].reason).toContain('256');
  });

  it('returns no matches when there are no rules', () => {
    expect(previewModelRuleMatches(MODELS, []).matched).toEqual([]);
  });
});
