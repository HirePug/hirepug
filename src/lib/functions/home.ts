import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { requireMember } from '#/lib/middleware.ts'
import { canManage } from '#/lib/schemas.ts'
import { careersUrl } from '#/server/db/custom-domains.ts'
import * as home from '#/server/db/home.ts'

export const getJobsOverview = createServerFn()
  .middleware([requireMember])
  .handler(({ context }) => home.getJobsOverview(context.membership))

export const jobsOverviewQuery = queryOptions({
  queryKey: [...jobsKey, 'overview'],
  queryFn: () => getJobsOverview(),
})

export const getYourJobs = createServerFn()
  .middleware([requireMember])
  .handler(({ context }) => home.listYourJobs(context.membership))

export const yourJobsQuery = queryOptions({
  queryKey: [...jobsKey, 'yours'],
  queryFn: () => getYourJobs(),
  staleTime: 60_000,
  // Every change to a job waits for this list to reload.
  retry: false,
})

/** Home's checklist for owners and admins. Null for members, who cannot do
 * most of its steps. */
export const getOnboarding = createServerFn()
  .middleware([requireMember])
  .handler(async ({ context }) => {
    if (!canManage(context.membership.role)) return null
    const { slug, ...steps } = await home.getOnboarding(context.orgId)
    return { ...steps, careersUrl: await careersUrl(slug) }
  })

export const onboardingQuery = queryOptions({
  queryKey: [...jobsKey, 'onboarding'],
  queryFn: () => getOnboarding(),
})
