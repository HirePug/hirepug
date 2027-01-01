import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { auditGroups } from '#/lib/audit.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { keysOf } from '#/lib/jobs.ts'
import {
  requireAdmin,
  requireAdminEvenIfReadOnly,
  requireMember,
  requireOwner,
  requireOwnerEvenIfReadOnly,
} from '#/lib/middleware.ts'
import { canManage, retentionSchema } from '#/lib/schemas.ts'
import { listAuditLog } from '#/server/db/audit.ts'
import type { AuditFilters } from '#/server/db/audit.ts'
import * as deletion from '#/server/db/deletion.ts'
import { findOrganization } from '#/server/db/organizations.ts'

export const getPrivacySettings = createServerFn()
  .middleware([requireAdmin])
  .handler(async ({ context: { orgId } }) => ({
    days: (await findOrganization(orgId))!.candidateRetentionDays,
  }))

export const privacySettingsQuery = queryOptions({
  queryKey: ['privacy-settings'],
  queryFn: () => getPrivacySettings(),
})

/** How many candidates a limit would delete the next time the job runs. */
export const countExpired = createServerFn()
  .middleware([requireAdmin])
  .validator(retentionSchema)
  .handler(({ data: { days }, context }) =>
    // The job runs once a day.
    days ? deletion.countExpiring(context.orgId, days, 1) : 0,
  )

export const saveRetention = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(retentionSchema)
  .handler(({ data, context }) =>
    deletion.setRetention(context.orgId, context.user.id, data.days),
  )

export const deleteCandidate = createServerFn({ method: 'POST' })
  .middleware([requireAdminEvenIfReadOnly])
  .validator(z.object({ candidateId: z.uuid() }))
  .handler(({ data, context }) =>
    deletion.deleteCandidate(context.orgId, context.user.id, data.candidateId),
  )

export const getDeletedCandidates = createServerFn()
  .middleware([requireMember])
  .validator(z.object({ page: z.int().min(1) }))
  .handler(({ data, context: { orgId, membership } }) => {
    if (!canManage(membership.role)) throw notFound()
    return deletion.listDeletedCandidates(orgId, data.page)
  })

export const deletedCandidatesQuery = (page: number) =>
  queryOptions({
    queryKey: [...jobsKey, 'deleted-candidates', page],
    queryFn: () => getDeletedCandidates({ data: { page } }),
  })

export const restoreCandidate = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ candidateId: z.uuid() }))
  .handler(({ data, context }) =>
    deletion.restoreCandidate(context.orgId, context.user.id, data.candidateId),
  )

export const deletePermanently = createServerFn({ method: 'POST' })
  .middleware([requireAdminEvenIfReadOnly])
  .validator(z.object({ candidateId: z.uuid() }))
  .handler(({ data, context }) =>
    deletion.deletePermanently(
      context.orgId,
      context.user.id,
      data.candidateId,
    ),
  )

export const deleteOrganization = createServerFn({ method: 'POST' })
  .middleware([requireOwnerEvenIfReadOnly])
  .validator(z.object({ name: z.string() }))
  .handler(async ({ data, context }) => {
    await deletion.deleteOrganization(context.orgId, data.name)
    // Its audit log is gone, so this is the only trace.
    console.log(
      `[audit] user ${context.user.id} deleted organization ${context.orgId}`,
    )
  })

export const getAuditLog = createServerFn()
  .middleware([requireOwner])
  .validator(
    z.object({
      group: z.enum(keysOf(auditGroups)).optional(),
      actor: z.string().max(40).optional(),
      limit: z.number().int().min(1).max(5000),
    }),
  )
  .handler(({ data, context }) => listAuditLog(context.orgId, data))

export const auditLogQuery = (filters: AuditFilters & { limit: number }) =>
  queryOptions({
    queryKey: ['audit-log', filters],
    queryFn: () => getAuditLog({ data: filters }),
    placeholderData: keepPreviousData,
  })
