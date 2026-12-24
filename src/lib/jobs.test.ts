import { describe, expect, it } from 'vitest'
import { formatSalary, jobSchema, questionSchema } from './jobs.ts'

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
