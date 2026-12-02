import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api.js';
import { persistAuthSession } from './authSession.js';

function createMemoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', createMemoryStorage());
  persistAuthSession(globalThis.localStorage as Storage, 'test-token');
});

afterEach(() => vi.unstubAllGlobals());

describe('profit API accounting filters', () => {
  it('sends explicitly empty pair exclusions so the last saved pair can be restored to revenue', async () => {
    const fetch = vi.fn().mockImplementation(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    await api.getProfitOverview({ mode: 'today', groupIds: [7], exclusions: [] });
    const explicit = new URL(fetch.mock.calls[0][0] as string, 'http://localhost');
    expect(explicit.searchParams.has('excludePairs')).toBe(true);
    expect(explicit.searchParams.get('excludePairs')).toBe('');
    await api.getProfitOverview({ mode: 'today', groupIds: [7] });
    const defaults = new URL(fetch.mock.calls[1][0] as string, 'http://localhost');
    expect(defaults.searchParams.has('excludePairs')).toBe(false);
  });
});
