import { describe, expect, it } from 'vitest'
import {
  closingFields,
  closingMoment,
  defaultStagesSchema,
  traitsSchema,
  formatSalary,
  initialStages,
  jobSchema,
  questionSchema,
  withNewStage,
} from './jobs.ts'
import type { DefaultStages } from './jobs.ts'

type DefaultStage = DefaultStages[number]

const form = {
  title: ' Engineer ',
  departmentId: '',
  locationId: '',
  workplaceType: 'remote',
  employmentType: 'full_time',
  experienceLevel: '',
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

  it('has an experience level, or none', () => {
    const level = (experienceLevel: string) =>
      jobSchema.parse({ ...form, experienceLevel }).experienceLevel
    expect(level('')).toBeNull()
    expect(level('senior')).toBe('senior')
    expect(errorOn({ experienceLevel: 'boss' })).toBe('experienceLevel')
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

it('traits are at most ten different names', () => {
  const problems = (traits: string[]) =>
    traitsSchema
      .safeParse(traits)
      .error?.issues.map(({ path, message }) => [path[0], message])
  const ten = Array.from({ length: 10 }, (_, n) => `Trait ${n}`)
  expect(traitsSchema.parse(ten)).toEqual(ten)
  expect(traitsSchema.parse([` ${'x'.repeat(60)} `])).toEqual(['x'.repeat(60)])
  expect(traitsSchema.parse([])).toEqual([])
  expect(problems([...ten, 'One more'])).toEqual([
    [undefined, 'A scorecard has at most 10 traits.'],
  ])
  expect(problems(['Speed', '  '])).toEqual([[1, 'Enter a trait.']])
  // All at once, each at its own field.
  expect(problems(['Speed', 'x'.repeat(61), ' sPEED '])).toEqual([
    [1, 'Use at most 60 characters.'],
    [2, 'This trait is already on the scorecard.'],
  ])
})

describe('default stages', () => {
  const applied: DefaultStage = { name: 'Applied', kind: 'applied' }
  const screening: DefaultStage = { name: 'Screening', kind: 'in_progress' }
  const offer: DefaultStage = { name: 'Offer', kind: 'offer' }
  const hired: DefaultStage = { name: 'Hired', kind: 'hired' }
  const problem = (stages: DefaultStage[]) =>
    defaultStagesSchema.safeParse(stages).error?.issues[0]?.message

  it('start with Applied, end with Hired and have one of each', () => {
    expect(problem(initialStages)).toBeUndefined()
    expect(problem([applied, hired])).toBeUndefined()
    const second = { ...applied, name: 'Again' }
    for (const wrong of [
      [],
      [applied],
      [hired],
      [screening, hired],
      [applied, screening],
      [screening, applied, hired],
      [applied, hired, screening],
      [applied, second, hired],
      [applied, { ...hired, name: 'Again' }, hired],
    ]) {
      expect(problem(wrong), JSON.stringify(wrong)).toBe(
        'Applied must stay first and Hired last.',
      )
    }
    expect(problem([applied, offer, { ...offer, name: 'B' }, hired])).toBe(
      'There can be only one offer stage.',
    )
  })

  it('refuse a name that is empty, too long or taken, and trim the others', () => {
    const named = (name: string) => [applied, { ...screening, name }, hired]
    expect(problem(named('  '))).toBe('Enter a name.')
    expect(problem(named('x'.repeat(61)))).toBe('Use at most 60 characters.')
    expect(problem(named(' aPPLIED '))).toBe(
      'There is already a stage called aPPLIED.',
    )
    expect(defaultStagesSchema.parse(named(` ${'x'.repeat(60)} `))[1]).toEqual({
      name: 'x'.repeat(60),
      kind: 'in_progress',
    })
  })

  it('get the real Offer back, but never a second one', () => {
    expect(withNewStage([applied, hired], 'oFFer')).toEqual([
      applied,
      { name: 'oFFer', kind: 'offer' },
      hired,
    ])
    const renamed = { ...offer, name: 'Contract' }
    expect(withNewStage([applied, renamed, hired], 'Offer')).toEqual([
      applied,
      renamed,
      { name: 'Offer', kind: 'in_progress' },
      hired,
    ])
    expect(withNewStage([applied, hired], 'Call')[1]?.kind).toBe('in_progress')
  })
})
