import { expect, it } from 'vitest'
import { scale } from '#/components/line-chart.tsx'
import { dayRange, percent, summary } from './report-summary.ts'

const when = 'in the last 30 days'

it('says how many applied and where most came from', () => {
  const careers = (applications: number) => [
    { source: 'careers_page' as const, applications },
  ]
  expect(
    summary(261, when, [
      ...careers(143),
      { source: 'embed', applications: 58 },
    ]),
  ).toBe(
    '261 people applied in the last 30 days. More than half came from your careers page.',
  )
  expect(summary(0, when, [])).toBe('Nobody applied in the last 30 days.')
  expect(summary(1, when, careers(1))).toBe(
    '1 person applied in the last 30 days.',
  )
  expect(summary(1200, when, careers(1200))).toBe(
    '1,200 people applied in the last 30 days. All came from your careers page.',
  )
  expect(summary(4, when, careers(3))).toMatch(/Most came from/)
  expect(summary(4, when, careers(2))).toMatch(/Half came from/)
  expect(summary(10, when, [{ source: 'manual', applications: 4 }])).toMatch(
    /40% were added by your team\.$/,
  )
})

it('writes periods and shares', () => {
  expect(dayRange('2026-11-22', '2026-12-20')).toBe('22 Nov to 20 Dec 2026')
  expect(dayRange('2025-12-01', '2026-01-31')).toBe('1 Dec 2025 to 31 Jan 2026')
  expect(percent(29, 169)).toBe(17)
  expect(percent(3, 0)).toBe(0)
})

it('puts a round number just above the highest point', () => {
  expect(scale(21)).toEqual({ top: 25, ticks: [0, 5, 10, 15, 20] })
  expect(scale(20)).toEqual({ top: 25, ticks: [0, 5, 10, 15, 20] })
  expect(scale(0)).toEqual({ top: 1, ticks: [0] })
  expect(scale(4)).toEqual({ top: 5, ticks: [0, 1, 2, 3, 4] })
  expect(scale(980).top).toBe(1000)
  expect(scale(980).ticks).toHaveLength(5)
})
