import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { requireAdmin, requireMember } from '#/lib/middleware.ts'
import { forRole } from '#/server/db/managed-list.ts'
import * as sources from '#/server/db/sources.ts'

const sourceId = z.uuid()
const index = z.int().min(0).optional()

/** Everyone can add candidates, so everyone can read the sources. */
export const listSources = createServerFn()
  .middleware([requireMember])
  .handler(async ({ context }) =>
    forRole(context.membership.role, await sources.listSources(context.orgId)),
  )

export const sourcesQuery = queryOptions({
  // Adding candidates changes the counts, and renaming what applications show.
  queryKey: [...jobsKey, 'sources'],
  queryFn: () => listSources(),
})

export const addSource = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  // The data layer checks the name, for a message people can read.
  .validator(
    z.object({ name: z.string(), index, archived: z.boolean().optional() }),
  )
  .handler(({ data, context }) => sources.addSource(context.orgId, data))

export const renameSource = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ sourceId, name: z.string() }))
  .handler(({ data, context }) =>
    sources.renameSource(context.orgId, data.sourceId, data.name),
  )

export const reorderSources = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ ids: z.array(sourceId) }))
  .handler(({ data, context }) =>
    sources.reorderSources(context.orgId, data.ids),
  )

export const archiveSource = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ sourceId, archived: z.boolean(), index }))
  .handler(({ data, context }) =>
    sources.setSourceArchived(
      context.orgId,
      data.sourceId,
      data.archived,
      data.index,
    ),
  )

export const deleteSource = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ sourceId }))
  .handler(({ data, context }) =>
    sources.deleteSource(context.orgId, data.sourceId),
  )
