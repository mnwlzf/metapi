import { describe, expect, it } from 'vitest';
import { buildDsn, describeDsn, normalizeDsn, replaceDsnParts } from './sub2apiReadOnlyDb.js';

/**
 * The connection is edited as five fields and stored as one DSN, so the round trip
 * between them is what can silently corrupt a credential.
 */
describe('downstream DSN assembly', () => {
  it('builds a DSN from the form fields', () => {
    expect(buildDsn({ host: 'db.internal', port: '5432', database: 'sub2api', user: 'metapi_ro', password: 'pw' }))
      .toBe('postgres://metapi_ro:pw@db.internal:5432/sub2api');
  });

  it('omits the port when the form leaves it empty', () => {
    expect(buildDsn({ host: 'db', port: '', database: 'sub2api', user: 'ro', password: 'pw' }))
      .toBe('postgres://ro:pw@db/sub2api');
  });

  it('percent-encodes credentials so punctuation cannot be parsed as structure', () => {
    const dsn = buildDsn({ host: 'db', port: '5432', database: 'sub2api', user: 'ro@corp', password: 'p@ss:w/rd?#1' });
    expect(dsn).not.toBeNull();
    // Without encoding, `@` and `/` would move the host and path of the URL.
    expect(dsn).toBe('postgres://ro%40corp:p%40ss%3Aw%2Frd%3F%231@db:5432/sub2api');
    expect(describeDsn(dsn as string)).toEqual({ host: 'db', port: '5432', database: 'sub2api', user: 'ro@corp' });
  });

  it('rejects an incomplete or malformed form instead of storing a broken DSN', () => {
    expect(buildDsn({ host: '', port: '5432', database: 'sub2api', user: 'ro', password: 'pw' })).toBeNull();
    expect(buildDsn({ host: 'db', port: '5432', database: '', user: 'ro', password: 'pw' })).toBeNull();
    expect(buildDsn({ host: 'db', port: '5432', database: 'sub2api', user: '', password: 'pw' })).toBeNull();
    expect(buildDsn({ host: 'db', port: 'abc', database: 'sub2api', user: 'ro', password: 'pw' })).toBeNull();
    expect(normalizeDsn('mysql://ro:pw@db/sub2api')).toBeNull();
  });

  it('keeps the stored password when only the other fields change', () => {
    const stored = 'postgres://ro:p%40ss@old-host:5432/sub2api';
    const next = replaceDsnParts(stored, { host: 'new-host', port: '6543', database: 'sub2api', user: 'ro' });

    expect(next).toBe('postgres://ro:p%40ss@new-host:6543/sub2api');
    // The secret survives the round trip unescaped.
    expect(next).toContain('p%40ss');
  });

  it('never returns the password in the redacted view', () => {
    const parts = describeDsn('postgres://ro:s3cret@db:5432/sub2api');
    expect(JSON.stringify(parts)).not.toContain('s3cret');
    expect(parts.user).toBe('ro');
  });
});
