import { z } from 'zod'

// The period and job of a report, shared by the browser and the server. Days
// are in UTC, as everywhere that a date is shown without a time.

export const periods = {
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  '12m': 'Last 12 months',
  custom: 'Custom',
}

const day = z.union([z.literal(''), z.iso.date()])

export const reportFilterSchema = z.object({
  period: z.enum(['30d', '90d', '12m', 'custom']).default('30d').catch('30d'),
  // Only used for a custom period.
  from: day.default('').catch(''),
  to: day.default('').catch(''),
  job: z
    .union([z.literal(''), z.uuid()])
    .default('')
    .catch(''),
})
export type ReportFilter = z.output<typeof reportFilterSchema>

export const EARLIEST_DAY = '2000-01-01'
const isoDay = (date: Date) => date.toISOString().slice(0, 10)

/** The first and the last day of a report, and the steps of its line chart. */
export function reportRange(
  { period, from, to }: Pick<ReportFilter, 'period' | 'from' | 'to'>,
  now = new Date(),
) {
  const today = isoDay(now)
  const daysAgo = (days: number) =>
    isoDay(new Date(now.getTime() - days * 86_400_000))
  let first = daysAgo(29)
  let last = today
  if (period === '90d') first = daysAgo(89)
  // Whole months, because a part of one would look like a drop in the chart.
  if (period === '12m') {
    first = isoDay(
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1)),
    )
  }
  if (period === 'custom') {
    const clamp = (value: string) =>
      value < EARLIEST_DAY ? EARLIEST_DAY : value > today ? today : value
    last = clamp(to || today)
    first = clamp(from || daysAgo(29))
    if (first > last) [first, last] = [last, first]
  }
  const days = (Date.parse(last) - Date.parse(first)) / 86_400_000 + 1
  const step = days <= 45 ? 'day' : days <= 200 ? 'week' : 'month'
  return { from: first, to: last, step } as const
}
export type ReportRange = ReturnType<typeof reportRange>
