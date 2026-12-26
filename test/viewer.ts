import type { Viewer } from '../src/server/db/job-access.ts'

/** An owner, for tests that are not about who can see which job. */
export const asOwner = (orgId: string, userId = ''): Viewer => ({
  orgId,
  userId,
  role: 'owner',
})
