import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { requireMember } from '#/lib/middleware.ts'
import { listJobSuggestions } from '#/server/db/job-suggestions.ts'

export const getJobSuggestions = createServerFn()
  .middleware([requireMember])
  .handler(({ context }) => listJobSuggestions(context.orgId))

export const jobSuggestionsQuery = queryOptions({
  queryKey: [...jobsKey, 'suggestions'],
  queryFn: () => getJobSuggestions(),
})
