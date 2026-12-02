import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('intelligence probing architecture', () => {
  it('keeps API routes as adapters and reuses shared group-rate and model catalogs', () => {
    const route = source('../routes/api/intelligenceProbe.ts');
    expect(route).not.toMatch(/from ['"].*(?:db\/|intelligenceProbeClient)/);
    expect(route).not.toMatch(/\bfetch\(|setInterval|api_key/);
    const service = source('./intelligenceProbeService.ts');
    expect(service).toContain("from './upstreamGroupRateResolver.js'");
    expect(service).toContain('schema.tokenModelAvailability');
    expect(service).toContain("from './siteApiEndpointService.js'");
    expect(service).toContain("from './platforms/standardApiProvider.js'");
    expect(service).not.toMatch(/update\(schema\.(?:accountTokens|accounts)\)\.set\(\{\s*(?:enabled|status):/);
  });
  it('keeps quarantine out of manual enablement and enforces it in both routing credential paths', () => {
    const token = source('./accountTokenService.ts');
    expect(token).toContain('token.intelligenceBlocked !== true');
    expect(token).toContain('token.manualDisabled !== true');
    expect(source('./tokenRouterSelectionEngine.ts')).toContain('if (candidate.account.intelligenceBlocked) return null');
    expect(source('./modelService.ts')).toContain('if (row.accounts.intelligenceBlocked) continue');
  });
  it('isolates untrusted generated artwork in a sandbox with no external requests', () => {
    const preview = source('../../web/pages/intelligence-probe/ResultPreview.tsx');
    expect(preview).toContain('sandbox="allow-scripts"');
    expect(preview).not.toContain('allow-same-origin');
    expect(preview).not.toContain('dangerouslySetInnerHTML');
    expect(preview).toContain("connect-src 'none'");
    expect(preview).toContain("default-src 'none'");
  });
});
