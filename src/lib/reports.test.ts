import { expect, it } from 'vitest'
import { reportRange } from './reports.ts'

const now = new Date('2028-02-29T23:30:00Z')
const range = (period: '30d' | '90d' | '12m' | 'custom', from = '', to = '') =>
  Object.values(reportRange({ period, from, to }, now))

it('covers whole days up to today', () => {
  expect(range('30d')).toEqual(['2028-01-31', '2028-02-29', 'day'])
  expect(range('90d')).toEqual(['2027-12-02', '2028-02-29', 'week'])
  expect(range('12m')).toEqual(['2027-03-01', '2028-02-29', 'month'])
})

it('repairs custom periods', () => {
  expect(range('custom', '2028-02-10', '2028-02-01')).toEqual([
    '2028-02-01',
    '2028-02-10',
    'day',
  ])
  expect(range('custom', '0002-01-01', '9999-01-01')).toEqual([
    '2000-01-01',
    '2028-02-29',
    'month',
  ])
  expect(range('custom')).toEqual(range('30d'))
})
