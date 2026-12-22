import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { requireMember } from '#/lib/middleware.ts'
import * as home from '#/server/db/home.ts'

export const getJobsOverview = createServerFn()
  .middleware([requireMember])
  .handler(({ context }) => home.getJobsOverview(context.orgId))

export const jobsOverviewQuery = queryOptions({
  queryKey: [...jobsKey, 'overview'],
  queryFn: () => getJobsOverview(),
})
