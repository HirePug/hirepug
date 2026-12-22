import { describe, expect, it } from 'vitest'
import { readAmount, salaryNote } from './salary.ts'

describe('readAmount', () => {
  it('reads commas, spaces and thousands', () => {
    expect(readAmount('28,000')).toBe(28000)
    expect(readAmount(' 28 000 ')).toBe(28000)
    expect(readAmount('28k')).toBe(28000)
    expect(readAmount('28.5K')).toBe(28500)
    expect(readAmount('')).toBeNull()
    expect(readAmount('lots')).toBeNull()
  })
})

describe('salaryNote', () => {
  it('says what people will see', () => {
    expect(salaryNote('28k', '32,000', 'EUR', 'per year')).toEqual({
      text: 'People will see: €28,000 to €32,000 per year',
      problem: false,
    })
    expect(salaryNote('', '40', 'USD', 'per hour').text).toBe(
      'People will see: Up to $40 per hour',
    )
    expect(salaryNote('', '', 'USD', 'per year').text).toBe(
      'No salary will be shown on the job post.',
    )
  })
  it('points out mistakes', () => {
    expect(salaryNote('abc', '', 'EUR', 'per year')).toEqual({
      text: 'Use numbers only, such as 28,000 or 28k.',
      problem: true,
    })
    expect(salaryNote('5', '4', 'EUR', 'per year').problem).toBe(true)
  })
})
