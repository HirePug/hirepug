import { queryOptions } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { longEnough } from '#/lib/functions/emails.ts'
import { defaultStagesQuery } from '#/lib/functions/organization.ts'
import { requireAdmin, requireMember } from '#/lib/middleware.ts'
import { forRole } from '#/server/db/managed-list.ts'
import * as scorecards from '#/server/db/scorecards.ts'

const scorecardId = z.uuid()
const traits = z.array(z.string())
const index = z.int().min(0).optional()

/** Members choose from them for the stages of a job. */
export const listScorecards = createServerFn()
  .middleware([requireMember])
  .handler(async ({ context }) =>
    forRole(
      context.membership.role,
      await scorecards.listScorecards(context.orgId),
    ),
  )

export const scorecardsQuery = queryOptions({
  // The default stages change the counts, and show the names.
  queryKey: [...defaultStagesQuery.queryKey, 'scorecards'],
  queryFn: () => listScorecards(),
  // Says soon that there is no connection.
  networkMode: 'always',
  retry: 1,
  // The error stays until someone tries again, as their press would otherwise
  // land on what takes its place.
  refetchOnReconnect: false,
})

/** Loads them for a page that opens. Never fails, and never takes long: without
 * them, the page still works. Waits also for what started when the pointer came to
 * the link, but not again after a failure. */
export function askForScorecards(queryClient: QueryClient) {
  const known = queryClient.getQueryState(scorecardsQuery.queryKey)
  if (known?.data || known?.errorUpdateCount) return
  return Promise.race([
    queryClient.prefetchQuery(scorecardsQuery),
    longEnough(),
  ])
}

export const addScorecard = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  // The data layer checks the texts, for a message people can read.
  .validator(
    z.object({
      name: z.string(),
      index,
      archived: z.boolean().optional(),
      traits: traits.optional(),
    }),
  )
  .handler(({ data, context }) => scorecards.addScorecard(context.orgId, data))

export const renameScorecard = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ scorecardId, name: z.string() }))
  .handler(({ data, context }) =>
    scorecards.renameScorecard(context.orgId, data.scorecardId, data.name),
  )

export const saveTraits = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ scorecardId, traits, original: traits }))
  .handler(({ data, context }) =>
    scorecards.saveTraits(
      context.orgId,
      data.scorecardId,
      data.traits,
      data.original,
    ),
  )

export const reorderScorecards = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ ids: z.array(scorecardId) }))
  .handler(({ data, context }) =>
    scorecards.reorderScorecards(context.orgId, data.ids),
  )

export const archiveScorecard = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ scorecardId, archived: z.boolean(), index }))
  .handler(({ data, context }) =>
    scorecards.setScorecardArchived(
      context.orgId,
      data.scorecardId,
      data.archived,
      data.index,
    ),
  )

export const deleteScorecard = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ scorecardId }))
  .handler(({ data, context }) =>
    scorecards.deleteScorecard(context.orgId, data.scorecardId),
  )
