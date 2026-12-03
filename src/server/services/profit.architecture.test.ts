import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

describe('profit analytics boundaries', () => {
  it('keeps aggregation pure and routes as adapters using the existing read-only transport', () => {
    const analysis = source('./profitAnalytics.ts');
    expect(analysis).not.toMatch(/from ['"].*(?:routes|db\/|sub2apiReadOnlyDb)/);
    expect(analysis).not.toMatch(/\bfetch\(|queryDownstreamDb|new Date\(/);
    const route = source('../routes/api/profit.ts');
    expect(route).not.toMatch(/SELECT |SUM\(|queryDownstreamDb|buildProfitAnalytics/);
    const reader = source('./downstreamUsageService.ts');
    expect(reader).toContain("from './sub2apiReadOnlyDb.js'");
    expect(reader).not.toMatch(/INSERT INTO|UPDATE usage_logs|DELETE FROM/);
    const page = source('../../web/pages/profit/ProfitPanel.tsx');
    expect(page).toContain("from './ProfitGroupWorkspace.js'");
    expect(page).toContain("from './ProfitUsageAnalysis.js'");
    expect(page).not.toMatch(/from ['"]\.\.\/[^'"]*pages\//);
  });
});
