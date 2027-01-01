import { eq, isNull, sql } from 'drizzle-orm'
import { defaultRejectionReasons, reasonNameSchema } from '#/lib/application.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { managedList } from '#/server/db/managed-list.ts'
import {
  application,
  applicationTable,
  organization,
  rejectionReason,
} from '#/server/db/schema.ts'

// Data access for the reasons a team can choose from when it rejects someone.
// As everywhere, `orgId` never comes from client input.

/**
 * The reason and the details of a rejection as one text, for queries that join
 * `rejectionReason`. The same as `rejectionText`, which is for the timeline.
 */
export const rejectedReason = sql<
  string | null
>`nullif(concat_ws(': ', ${rejectionReason.name}, ${application.rejectedDetails}), '')`

export const rejectionText = (name?: string, details?: string) =>
  [name, details].filter(Boolean).join(': ')

/**
 * Makes other changes to the list wait. The first call for an organization
 * adds the default reasons.
 */
async function lockReasons(tx: Tx, orgId: string) {
  const [org] = await tx
    .select({ added: organization.rejectionReasonsAdded })
    .from(organization)
    .where(eq(organization.id, orgId))
    .for('no key update')
  if (!org || org.added) return
  await tx.insert(rejectionReason).values(
    defaultRejectionReasons.map((name, position) => ({
      organizationId: orgId,
      name,
      position,
    })),
  )
  await tx
    .update(organization)
    .set({ rejectionReasonsAdded: true })
    .where(eq(organization.id, orgId))
}

const reasons = managedList({
  table: rejectionReason,
  usedIn: applicationTable,
  usedBy: applicationTable.rejectedReasonId,
  isShown: isNull(applicationTable.deletedAt),
  noun: 'reason',
  nameSchema: reasonNameSchema,
  lock: lockReasons,
})

export const {
  lockForUse: lockReasonForUse,
  add: addReason,
  rename: renameReason,
  reorder: reorderReasons,
  setArchived: setReasonArchived,
  remove: deleteReason,
} = reasons

/** All reasons, in order, the archived ones last and by name. */
export async function listReasons(orgId: string) {
  const [org] = await getDb()
    .select({ added: organization.rejectionReasonsAdded })
    .from(organization)
    .where(eq(organization.id, orgId))
  if (!org?.added) await getDb().transaction((tx) => lockReasons(tx, orgId))
  return reasons.list(orgId)
}
