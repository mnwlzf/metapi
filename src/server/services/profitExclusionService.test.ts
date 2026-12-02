import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  scope: vi.fn(),
  dimensions: vi.fn(),
}));

vi.mock('./profitScopeStore.js', () => ({ readProfitScope: mocks.scope }));
vi.mock('./downstreamUsageService.js', () => ({ fetchDimensions: mocks.dimensions }));

import { readExclusionWorkspace } from './profitExclusionService.js';

describe('exclusion workspace', () => {
  beforeEach(() => {
    mocks.scope.mockResolvedValue({ groupIds: [7], exclusions: [{ groupId: 7, userId: 5 }], excludedGroupIds: [11] });
  });

  it('returns the platform catalog next to the saved pairs', async () => {
    mocks.dimensions.mockResolvedValue({
      ok: true,
      dimensions: {
        groups: [{ groupId: 7, name: 'mine', platform: 'new-api', status: 'active' }],
        users: [{ userId: 5, name: 'me', email: 'me@example.com' }],
        truncated: false,
      },
    });

    const workspace = await readExclusionWorkspace('me');

    expect(mocks.dimensions).toHaveBeenCalledWith('me');
    expect(workspace).toMatchObject({
      status: 'ok',
      groupIds: [7],
      exclusions: [{ groupId: 7, userId: 5 }], excludedGroupIds: [11],
      truncated: false,
    });
    expect(workspace.groups).toHaveLength(1);
    expect(workspace.users[0]).toMatchObject({ userId: 5, name: 'me' });
  });

  it('keeps the saved pairs when the platform is unreachable', async () => {
    mocks.dimensions.mockResolvedValue({ ok: false, status: 'unconfigured' });

    const workspace = await readExclusionWorkspace();

    expect(workspace).toMatchObject({
      status: 'unconfigured',
      groups: [],
      users: [],
      groupIds: [7],
      exclusions: [{ groupId: 7, userId: 5 }], excludedGroupIds: [11],
    });
  });

  it('passes the failure detail through', async () => {
    mocks.dimensions.mockResolvedValue({ ok: false, status: 'error', detail: 'ECONNREFUSED' });

    await expect(readExclusionWorkspace()).resolves.toMatchObject({ status: 'error', detail: 'ECONNREFUSED' });
  });
});
