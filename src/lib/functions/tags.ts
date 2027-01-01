import { queryOptions } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { PAGE_SIZE } from '#/lib/application.ts'
import { candidateQuery } from '#/lib/functions/applications.ts'
import type {
  ApplicationDetails,
  getPipeline,
  listApplications,
} from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { talentPoolKey } from '#/lib/functions/talent-pool.ts'
import type { TalentPool } from '#/lib/functions/talent-pool.ts'
import { requireAdmin, requireMember } from '#/lib/middleware.ts'
import { forRole } from '#/server/db/managed-list.ts'
import * as tags from '#/server/db/tags.ts'

const id = z.uuid()
const index = z.int().min(0).optional()

/** Everyone who works with candidates can choose from the tags. */
export const listTags = createServerFn()
  .middleware([requireMember])
  .handler(async ({ context: { membership } }) =>
    forRole(membership.role, await tags.listTags(membership)),
  )

export const tagsQuery = queryOptions({
  // Candidates change the counts, and renaming changes what they show.
  queryKey: [...jobsKey, 'tags'],
  queryFn: () => listTags(),
  // Says soon that there is no connection.
  networkMode: 'always',
  retry: 1,
  // The error stays until someone tries again, as their press would otherwise
  // land on what takes its place.
  refetchOnReconnect: false,
})

export const addTag = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  // The data layer checks the name, for a message people can read.
  .validator(
    z.object({ name: z.string(), index, archived: z.boolean().optional() }),
  )
  .handler(({ data, context }) => tags.addTag(context.orgId, data))

export const renameTag = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ tagId: id, name: z.string() }))
  .handler(({ data, context }) =>
    tags.renameTag(context.orgId, data.tagId, data.name),
  )

export const reorderTags = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ ids: z.array(id) }))
  .handler(({ data, context }) => tags.reorderTags(context.orgId, data.ids))

export const archiveTag = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ tagId: id, archived: z.boolean(), index }))
  .handler(({ data, context }) =>
    tags.setTagArchived(context.orgId, data.tagId, data.archived, data.index),
  )

export const deleteTag = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ tagId: id }))
  .handler(({ data, context }) => tags.deleteTag(context.orgId, data.tagId))

/** Gives people a tag from the list, or a new one with this name. */
export const tagCandidates = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(
    z.object({
      candidateIds: z.array(id).min(1).max(PAGE_SIZE),
      tag: z.union([z.object({ id }), z.object({ name: z.string() })]),
    }),
  )
  .handler(({ data, context }) =>
    tags.tagCandidates(context.membership, data.candidateIds, data.tag),
  )

export const untagCandidate = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ candidateId: id, tagId: id }))
  .handler(({ data, context }) =>
    tags.untagCandidate(context.membership, data.candidateId, data.tagId),
  )

/** What someone has, in the order of the list. */
export type Tag = { id: string; name: string }

/** Changes the tags of a person wherever the browser remembers them. */
export function showTags(
  queryClient: QueryClient,
  candidateId: string,
  change: (tags: Tag[]) => Tag[],
) {
  const changeIn = <T extends { candidateId: string; tags: Tag[] }>(
    rows: T[],
  ) =>
    rows.map((row) =>
      row.candidateId === candidateId
        ? { ...row, tags: change(row.tags) }
        : row,
    )
  queryClient.setQueriesData<Awaited<ReturnType<typeof getPipeline>>>(
    { predicate: ({ queryKey }) => queryKey.at(-1) === 'pipeline' },
    (cards) => cards && changeIn(cards),
  )
  queryClient.setQueriesData<Awaited<ReturnType<typeof listApplications>>>(
    { queryKey: [...jobsKey, 'applications'] },
    (result) => result && { ...result, rows: changeIn(result.rows) },
  )
  queryClient.setQueriesData<TalentPool | null>(
    { queryKey: talentPoolKey },
    (result) => result && { ...result, rows: changeIn(result.rows) },
  )
  queryClient.setQueryData(
    candidateQuery(candidateId).queryKey,
    (person) => person && { ...person, tags: change(person.tags) },
  )
  queryClient.setQueriesData<ApplicationDetails>(
    { queryKey: [...jobsKey, 'application'] },
    (found) =>
      found?.candidate.id === candidateId
        ? { ...found, tags: change(found.tags) }
        : found,
  )
}
