import { getDb } from '../src/server/db/client.ts'
import type { Viewer } from '../src/server/db/job-access.ts'
import { member } from '../src/server/db/schema.ts'

/** An owner, for tests that are not about who can see which job. */
export const asOwner = (orgId: string, userId = ''): Viewer => ({
  orgId,
  userId,
  role: 'owner',
})

/** Makes someone an owner for real, as is needed to create jobs. */
export const joinAsOwner = (userId: string, ...orgIds: string[]) =>
  getDb()
    .insert(member)
    .values(
      orgIds.map((organizationId) => ({
        organizationId,
        userId,
        role: 'owner',
      })),
    )
