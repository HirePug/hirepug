import { expect, it } from 'vitest'
import { scale } from '#/components/line-chart.tsx'
import { dayRange, formatWait, percent, summary } from './report-summary.ts'

const when = 'in the last 30 days'
const none = 'Nobody was hired or rejected.'
const numbers = (applications: number, hires = 0, rejections = 0) => ({
  applications,
  hires,
  rejections,
})

it('says how many applications came in and where most came from', () => {
  const careers = (applications: number) => [
    { name: 'Careers page', system: 'careers_page' as const, applications },
  ]
  expect(
    summary(numbers(261), when, [
      ...careers(143),
      { name: 'Widget', system: 'embed', applications: 58 },
    ]),
  ).toBe(
    '261 applications in the last 30 days. More than half came from your careers page. ' +
      none,
  )
  expect(summary(numbers(0), when, [])).toBe(
    'No applications in the last 30 days. Nobody was hired or rejected.',
  )
  expect(summary(numbers(1), when, careers(1))).toBe(
    '1 application in the last 30 days. ' + none,
  )
  expect(
    summary(numbers(3), when, [{ name: null, system: null, applications: 3 }]),
  ).toBe(
    '3 applications in the last 30 days. All were added by your team. ' + none,
  )
  expect(summary(numbers(1200), when, careers(1200))).toBe(
    '1,200 applications in the last 30 days. All came from your careers page. ' +
      none,
  )
  expect(summary(numbers(4), when, careers(3))).toMatch(/Most came from/)
  expect(summary(numbers(4), when, careers(2))).toMatch(/Half came from/)
  expect(
    summary(numbers(10), when, [{ name: null, system: null, applications: 4 }]),
  ).toMatch(/ 40% were added by your team\. Nobody/)
  const most = (name: string, system: 'embed' | null) =>
    summary(numbers(4), when, [{ name, system, applications: 3 }])
  expect(most('Widget', 'embed')).toContain(
    'Most came from the widget on your website.',
  )
  expect(most('LinkedIn', null)).toContain(
    'Most came from the source "LinkedIn".',
  )
})

it('says how many were hired and rejected', () => {
  const text = (hires: number, rejections: number) =>
    summary(numbers(12, hires, rejections), when, [
      { name: 'Careers page', system: 'careers_page', applications: 9 },
    ])
  const first =
    '12 applications in the last 30 days. Most came from your careers page.'
  expect(text(2, 5)).toBe(`${first} You hired 2. You rejected 5.`)
  expect(text(1, 0)).toBe(`${first} You hired 1. Nobody was rejected.`)
  expect(text(0, 5)).toBe(`${first} Nobody was hired. You rejected 5.`)
  expect(text(0, 0)).toBe(`${first} ${none}`)
  expect(text(1200, 1200)).toBe(`${first} You hired 1,200. You rejected 1,200.`)
  // Hired in this period, but applied before it.
  expect(summary(numbers(0, 1), when, [])).toBe(
    'No applications in the last 30 days. You hired 1. Nobody was rejected.',
  )
})

it('writes periods and shares', () => {
  expect(dayRange('2026-11-22', '2026-12-20')).toBe('22 Nov to 20 Dec 2026')
  expect(dayRange('2025-12-01', '2026-01-31')).toBe('1 Dec 2025 to 31 Jan 2026')
  expect(percent(0, 1240)).toBe('0%')
  expect(percent(3, 1240)).toBe('< 1%')
  expect(percent(6, 1000)).toBe('1%')
  expect(percent(1, 100)).toBe('1%')
  expect(percent(29, 169)).toBe('17%')
  expect(percent(1240, 1240)).toBe('100%')
  expect(percent(3, 0)).toBe('0%')
})

it('writes a wait in hours below a day, and in days from there', () => {
  const hours = (value: number) => formatWait(value / 24)
  expect(hours(20 / 60)).toBe('< 1 hour')
  expect(hours(1)).toBe('1 hour')
  expect(hours(5)).toBe('5 hours')
  expect(hours(23.4)).toBe('23 hours')
  expect(hours(23.8)).toBe('1 day')
  expect(hours(60)).toBe('2.5 days')
})

it('puts a round number just above the highest point', () => {
  expect(scale(21)).toEqual({ top: 25, ticks: [0, 5, 10, 15, 20] })
  expect(scale(20)).toEqual({ top: 25, ticks: [0, 5, 10, 15, 20] })
  expect(scale(0)).toEqual({ top: 1, ticks: [0] })
  expect(scale(4)).toEqual({ top: 5, ticks: [0, 1, 2, 3, 4] })
  expect(scale(980).top).toBe(1000)
  expect(scale(980).ticks).toHaveLength(5)
})
