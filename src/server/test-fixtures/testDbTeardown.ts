import { rmSync } from 'node:fs';

/**
 * Tear down a test's temporary data directory.
 *
 * Every suite that boots the real database through `DATA_DIR` must close the
 * connection before deleting the directory: Windows keeps the SQLite file
 * locked while it is open, so `rmSync` raises EPERM and vitest reports the whole
 * file as failed even though every assertion passed.
 *
 * The import is dynamic so suites that never touched the database do not
 * initialise it just to close it.
 */
export async function closeTestDbAndRemoveDir(dataDir: string): Promise<void> {
  if (!dataDir) return;
  try {
    const dbModule = await import('../db/index.js');
    await dbModule.closeDbConnections();
  } catch {
    // The database module may never have been loaded by this suite.
  }
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
