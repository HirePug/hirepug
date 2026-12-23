import { intervals, planIds } from '#/server/billing/plans.ts'
import type { Interval, Plan } from '#/server/billing/plans.ts'
import { getEnv } from '#/server/env.ts'

export function productId(plan: Plan, interval: Interval) {
  const key =
    `CREEM_PRODUCT_${plan.toUpperCase()}_${interval.toUpperCase()}` as const
  const id = getEnv()[key as keyof ReturnType<typeof getEnv>]
  if (typeof id !== 'string') throw new Error(`${key} is not set.`)
  return id
}

/** The plan a Creem product stands for, or undefined for another product. */
export function planOfProduct(id: string) {
  for (const plan of planIds) {
    for (const interval of intervals) {
      if (productId(plan, interval) === id) return { plan, interval }
    }
  }
  return undefined
}
