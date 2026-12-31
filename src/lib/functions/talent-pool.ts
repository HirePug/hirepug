import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { PAGE_SIZE, candidateSchema } from '#/lib/application.ts'
import { MAX_SHOWN } from '#/lib/application-sort.ts'
import { fromForm } from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { requireMember } from '#/lib/middleware.ts'
import * as pool from '#/server/db/talent-pool.ts'

const id = z.uuid()

const listSchema = z.object({
  q: z.string().max(200),
  tag: id.optional(),
  size: z.int().min(1).max(MAX_SHOWN),
})

export const listTalentPool = createServerFn()
  .middleware([requireMember])
  .validator(listSchema)
  .handler(({ data, context }) => pool.listTalentPool(context.membership, data))
export type TalentPool = NonNullable<Awaited<ReturnType<typeof listTalentPool>>>

export const talentPoolKey = [...jobsKey, 'talent-pool']

/** Null for who does not see the pool. */
export const talentPoolQuery = (filter: z.input<typeof listSchema>) =>
  queryOptions({
    queryKey: [...talentPoolKey, filter],
    queryFn: () => listTalentPool({ data: filter }),
  })

/** Adds people whom the team knows. Returns how many were not in it yet. */
export const addToPool = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ candidateIds: z.array(id).min(1).max(PAGE_SIZE) }))
  .handler(({ data, context }) =>
    pool.addToPool(context.membership, data.candidateIds),
  )

/** Adds someone by hand, who may never have applied. */
export const addPersonToPool = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(fromForm(candidateSchema))
  .handler(({ data, context }) =>
    pool.addPersonToPool(context.membership, data),
  )

export const removeFromPool = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator(z.object({ candidateId: id }))
  .handler(({ data, context }) =>
    pool.removeFromPool(context.membership, data.candidateId),
  )
