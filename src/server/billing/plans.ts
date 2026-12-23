import { keysOf } from '#/lib/jobs.ts'

/**
 * HirePug Cloud's plans. Priced by open jobs, never by users: everyone on a
 * team is free on every plan. Prices are US dollars a month; a year costs ten
 * months.
 */
export const plans = {
  starter: {
    name: 'Starter',
    monthly: 49,
    openJobs: 3,
    canHideBranding: false,
  },
  growth: { name: 'Growth', monthly: 99, openJobs: 10, canHideBranding: true },
  scale: { name: 'Scale', monthly: 249, openJobs: 25, canHideBranding: true },
  unlimited: {
    name: 'Unlimited',
    monthly: 499,
    openJobs: null,
    canHideBranding: true,
  },
} as const satisfies Record<
  string,
  {
    name: string
    monthly: number
    /** Null: no limit. */
    openJobs: number | null
    canHideBranding: boolean
  }
>

export type Plan = keyof typeof plans
export const planIds = keysOf(plans)
export const intervals = ['monthly', 'annual'] as const
export type Interval = (typeof intervals)[number]

/** The trial behaves like this plan, without hiding the branding. */
export const TRIAL_PLAN: Plan = 'starter'

export const priceOf = (plan: Plan, interval: Interval) =>
  plans[plan].monthly * (interval === 'annual' ? 10 : 1)
