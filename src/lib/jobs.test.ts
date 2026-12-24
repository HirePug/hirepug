import { describe, expect, it } from 'vitest'
import {
  closingFields,
  closingMoment,
  formatSalary,
  jobSchema,
  questionSchema,
} from './jobs.ts'

const form = {
  title: ' Engineer ',
  department: '',
  location: '',
  workplaceType: 'remote',
  employmentType: 'full_time',
  description: '',
  salaryMin: '',
  salaryMax: '',
  salaryCurrency: 'eur',
  salaryPeriod: 'year',
  visibility: 'public',
  closingDate: '',
  closingTime: '23:59',
  closingTimeZone: 'UTC',
}
const errorOn = (input: object) =>
  jobSchema.safeParse({ ...form, ...input }).error?.issues[0]?.path[0]

describe('jobSchema', () => {
  it('reads a form, and accepts its own output on the server', () => {
    const job = jobSchema.parse({ ...form, salaryMax: '60000' })
    expect(job).toMatchObject({
      title: 'Engineer',
      salaryMin: null,
      salaryMax: 60000,
      salaryCurrency: 'EUR',
    })
    expect(jobSchema.parse(job)).toEqual(job)
  })

  it('accepts no other visibility than the two', () => {
    expect(errorOn({ visibility: 'unlisted' })).toBeUndefined()
    expect(errorOn({ visibility: 'secret' })).toBe('visibility')
    expect(errorOn({ visibility: undefined })).toBe('visibility')
  })

  it('checks the salary', () => {
    expect(errorOn({ salaryMin: '0', salaryMax: '0' })).toBeUndefined()
    expect(errorOn({ salaryMin: '2', salaryMax: '1' })).toBe('salaryMax')
    expect(errorOn({ salaryMin: '50k' })).toBe('salaryMin')
    expect(errorOn({ salaryMin: '-1' })).toBe('salaryMin')
    expect(errorOn({ salaryCurrency: 'EURO' })).toBe('salaryCurrency')
  })

  it('checks the closing date, but only if there is one', () => {
    const closingDate = '2027-01-31'
    expect(errorOn({ closingDate })).toBeUndefined()
    for (const wrong of ['2027-02-30', '9999-12-31', 'incomplete']) {
      const { error } = jobSchema.safeParse({ ...form, closingDate: wrong })
      expect(error?.issues, wrong).toMatchObject([
        { path: ['closingDate'], message: 'Choose a date.' },
      ])
    }
    expect(errorOn({ closingDate, closingTime: '' })).toBe('closingTime')
    expect(errorOn({ closingDate, closingTimeZone: 'Mars/Base' })).toBe(
      'closingTimeZone',
    )
    expect(errorOn({ closingTime: '', closingTimeZone: '' })).toBeUndefined()
    // A later rule never sees a time that cannot be read.
    const later = jobSchema.refine((job) => closingMoment(job) !== null)
    expect(
      later
        .safeParse({ ...form, closingDate, closingTime: '' })
        .error?.issues.map((issue) => issue.message),
    ).toEqual(['Choose a time.'])
  })
})

it.each([
  ['2027-01-31', '23:59', 'Asia/Kolkata', '2027-01-31T18:29'],
  ['2027-07-01', '23:59', 'Europe/Berlin', '2027-07-01T21:59'],
])('a job closing on %s at %s in %s', (date, time, zone, utc) => {
  const fields = {
    closingDate: date,
    closingTime: time,
    closingTimeZone: zone,
  }
  const closesAt = closingMoment(fields)
  expect(closesAt?.toISOString()).toBe(`${utc}:00.000Z`)
  expect(closingFields({ closesAt, closesAtTimeZone: zone })).toEqual(fields)
})

it('questionSchema reads options line by line and drops them for other types', () => {
  const question = { label: 'Q', options: 'a\n\n b \na', required: 'on' }
  const parsed = questionSchema.parse({ ...question, type: 'single_select' })
  expect(parsed).toEqual({
    label: 'Q',
    type: 'single_select',
    options: ['a', 'b'],
    required: true,
  })
  expect(questionSchema.parse(parsed)).toEqual(parsed)
  expect(
    questionSchema.safeParse({
      ...question,
      type: 'single_select',
      options: 'a\na',
    }).success,
  ).toBe(false)
  expect(
    questionSchema.parse({ label: 'Q', type: 'url', options: 'a\nb' }),
  ).toMatchObject({ options: [], required: false })
})

it('formatSalary covers every combination', () => {
  const salary = { salaryCurrency: 'EUR', salaryPeriod: 'year' } as const
  const format = (salaryMin: number | null, salaryMax: number | null) =>
    formatSalary({ ...salary, salaryMin, salaryMax })
  expect(format(null, null)).toBeNull()
  expect(format(50000, 60000)).toBe('€50,000 – €60,000 per year')
  expect(format(50000, 50000)).toBe('€50,000 per year')
  expect(format(50000, null)).toBe('From €50,000 per year')
  expect(format(null, 60000)).toBe('Up to €60,000 per year')
})
