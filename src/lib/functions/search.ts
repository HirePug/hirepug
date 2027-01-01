import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { requireMember } from '#/lib/middleware.ts'
import { viewedSchema } from '#/lib/recently-viewed.ts'
import type { Viewed } from '#/lib/recently-viewed.ts'
import * as db from '#/server/db/search.ts'

/** Also the most that can be typed. */
export const MAX_SEARCH = 200

export const search = createServerFn()
  .middleware([requireMember])
  .validator(z.object({ q: z.string().max(MAX_SEARCH).trim().min(1) }))
  .handler(({ data, context }) => db.search(context.membership, data.q))

/** Waits for a pause in the typing. The next text cancels the one before. */
export const searchQuery = (q: string) =>
  queryOptions({
    // Not with `jobsKey`: a change elsewhere would move the results.
    queryKey: ['search', q],
    queryFn: async ({ signal }) => {
      await new Promise((resolve) => setTimeout(resolve, 150))
      signal.throwIfAborted()
      return search({ data: { q }, signal })
    },
    staleTime: Infinity,
    // The same text finds what is there by then.
    gcTime: 0,
    // Says at once why it failed, also without a connection.
    retry: false,
    networkMode: 'always',
    // The error stays until someone tries again, as their press would otherwise
    // land on what takes its place.
    refetchOnReconnect: false,
  })

export const getRecentlyViewed = createServerFn()
  .middleware([requireMember])
  .validator(z.object({ viewed: viewedSchema }))
  .handler(({ data, context }) =>
    db.listRecentlyViewed(context.membership, data.viewed),
  )

/** `whose` keeps the answers for two people with the same list apart. */
export const recentlyViewedQuery = (whose: string, viewed: Viewed[]) =>
  queryOptions({
    queryKey: [...jobsKey, 'recently-viewed', whose, viewed],
    queryFn: () => getRecentlyViewed({ data: { viewed } }),
    // A visit never starts with what may be gone or renamed.
    gcTime: 0,
  })
