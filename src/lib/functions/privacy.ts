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
import {
  canManage,
  retentionConsentSchema,
  retentionSchema,
} from '#/lib/schemas.ts'
import { listAuditLog } from '#/server/db/audit.ts'
import type { AuditFilters } from '#/server/db/audit.ts'
import * as deletion from '#/server/db/deletion.ts'
import {
  findOrganization,
  setRetentionConsent,
} from '#/server/db/organizations.ts'
import { getEnv } from '#/server/env.ts'

export const getPrivacySettings = createServerFn()
  .middleware([requireAdmin])
  .handler(async ({ context: { orgId, user } }) => {
    const organization = (await findOrganization(orgId))!
    return {
      ...(await deletion.findRetention(orgId, user.id)),
      consent: {
        text: organization.retentionConsentText,
        required: organization.retentionConsentRequired,
      },
    }
  })

export const privacySettingsQuery = queryOptions({
  queryKey: ['privacy-settings'],
  queryFn: () => getPrivacySettings(),
})

/** How many candidates the periods would delete the next time the job runs, and
 * in the next 30 days. */
export const countExpired = createServerFn()
  .middleware([requireAdmin])
  .validator(retentionSchema.unwrap())
  .handler(async ({ data, context: { orgId } }) => {
    const [tonight, soon] = await Promise.all([
      // The job runs once a day.
      deletion.countExpiring(orgId, data, 1),
      deletion.countExpiring(orgId, data, 30),
    ])
    return { tonight, soon }
  })

export const saveRetention = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ periods: retentionSchema, seen: retentionSchema }))
  .handler(({ data: { periods, seen }, context }) =>
    deletion.setRetention(context.orgId, context.user.id, periods, seen),
  )

export const saveRetentionConsent = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(retentionConsentSchema.partial())
  .handler(({ data, context }) => setRetentionConsent(context.orgId, data))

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
  .handler(async ({ data, context }) => ({
    ...(await listAuditLog(context.orgId, data)),
    customDomains: getEnv().CUSTOM_DOMAINS_ENABLED,
  }))

export const auditLogQuery = (filters: AuditFilters & { limit: number }) =>
  queryOptions({
    queryKey: ['audit-log', filters],
    queryFn: () => getAuditLog({ data: filters }),
    placeholderData: keepPreviousData,
  })
