import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { eventTemplateSchema } from '#/lib/interviews.ts'
import { requireAdmin, requireMember } from '#/lib/middleware.ts'
import * as eventTemplates from '#/server/db/event-templates.ts'
import { forRole } from '#/server/db/managed-list.ts'

const eventTemplateId = z.uuid()
const index = z.int().min(0).optional()
const details = eventTemplateSchema.extend({ includeCandidate: z.boolean() })

/** Members choose from them for the stages of a job. */
export const listEventTemplates = createServerFn()
  .middleware([requireMember])
  .handler(async ({ context }) =>
    forRole(
      context.membership.role,
      await eventTemplates.listEventTemplates(context.orgId),
    ),
  )

export const eventTemplatesQuery = queryOptions({
  // The stages of jobs change the counts, and show the names.
  queryKey: [...jobsKey, 'event-templates'],
  queryFn: () => listEventTemplates(),
})

export const addEventTemplate = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  // The data layer checks the name, for a message people can read.
  .validator(
    z.object({
      name: z.string(),
      index,
      archived: z.boolean().optional(),
      details: details.optional(),
    }),
  )
  .handler(({ data, context }) =>
    eventTemplates.addEventTemplate(context.orgId, data),
  )

export const renameEventTemplate = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ eventTemplateId, name: z.string() }))
  .handler(({ data, context }) =>
    eventTemplates.renameEventTemplate(
      context.orgId,
      data.eventTemplateId,
      data.name,
    ),
  )

export const saveEventTemplateDetails = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ eventTemplateId, details, original: details }))
  .handler(({ data, context }) =>
    eventTemplates.saveEventTemplateDetails(
      context.orgId,
      data.eventTemplateId,
      data.details,
      data.original,
    ),
  )

export const reorderEventTemplates = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ ids: z.array(eventTemplateId) }))
  .handler(({ data, context }) =>
    eventTemplates.reorderEventTemplates(context.orgId, data.ids),
  )

export const archiveEventTemplate = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ eventTemplateId, archived: z.boolean(), index }))
  .handler(({ data, context }) =>
    eventTemplates.setEventTemplateArchived(
      context.orgId,
      data.eventTemplateId,
      data.archived,
      data.index,
    ),
  )

export const deleteEventTemplate = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ eventTemplateId }))
  .handler(({ data, context }) =>
    eventTemplates.deleteEventTemplate(context.orgId, data.eventTemplateId),
  )
