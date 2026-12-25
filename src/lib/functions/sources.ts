import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { requireMember } from '#/lib/middleware.ts'
import * as sources from '#/server/db/sources.ts'

/** Everyone can add candidates, so everyone can read the sources. */
export const listSources = createServerFn()
  .middleware([requireMember])
  .handler(({ context }) => sources.listSources(context.orgId))

export const sourcesQuery = queryOptions({
  queryKey: [...jobsKey, 'sources'],
  queryFn: () => listSources(),
})
