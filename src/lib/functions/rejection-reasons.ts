import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { requireAdmin, requireMember } from '#/lib/middleware.ts'
import { forRole } from '#/server/db/managed-list.ts'
import * as reasons from '#/server/db/rejection-reasons.ts'

const reasonId = z.uuid()
const index = z.int().min(0).optional()

/** Everyone can reject candidates, so everyone can read the reasons. */
export const listRejectionReasons = createServerFn()
  .middleware([requireMember])
  .handler(async ({ context }) =>
    forRole(context.membership.role, await reasons.listReasons(context.orgId)),
  )

export const rejectionReasonsQuery = queryOptions({
  // Rejecting changes the counts, and renaming changes what applications show.
  queryKey: [...jobsKey, 'rejection-reasons'],
  queryFn: () => listRejectionReasons(),
  // For the reject dialog, when someone comes back from the settings.
  refetchOnWindowFocus: 'always',
})

export const addRejectionReason = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  // The data layer checks the name, for a message people can read.
  .validator(
    z.object({ name: z.string(), index, archived: z.boolean().optional() }),
  )
  .handler(({ data, context }) => reasons.addReason(context.orgId, data))

export const renameRejectionReason = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ reasonId, name: z.string() }))
  .handler(({ data, context }) =>
    reasons.renameReason(context.orgId, data.reasonId, data.name),
  )

export const reorderRejectionReasons = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ ids: z.array(reasonId) }))
  .handler(({ data, context }) =>
    reasons.reorderReasons(context.orgId, data.ids),
  )

export const archiveRejectionReason = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ reasonId, archived: z.boolean(), index }))
  .handler(({ data, context }) =>
    reasons.setReasonArchived(
      context.orgId,
      data.reasonId,
      data.archived,
      data.index,
    ),
  )

export const deleteRejectionReason = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ reasonId }))
  .handler(({ data, context }) =>
    reasons.deleteReason(context.orgId, data.reasonId),
  )
