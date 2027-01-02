import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_RESUME_BYTES,
  addCandidateSchema,
  answersSchema,
  applicationFilterSchema,
  applicationSchema,
  attachmentProblem,
  attachmentSchema,
  candidateSchema,
  exportFilterSchema,
  isAboutAttachments,
  isChanged,
  isFiltered,
  isGone,
  isWrongContent,
  noFilter,
  today,
  traitAverages,
} from './application.ts'
import type { Question } from './application.ts'
import { readForm, toForm } from './form-data.ts'
import { defaultFormSettings, formFields, keysOf } from './jobs.ts'
import type { FormSettings } from './jobs.ts'

const all = (setting: FormSettings['phone']): FormSettings => ({
  ...defaultFormSettings,
  ...Object.fromEntries(keysOf(formFields).map((field) => [field, setting])),
})
const settings = all('optional')
const empty = {
  fullName: 'Ada',
  email: 'ada@example.com',
  phone: '',
  pronouns: '',
  birthDate: '',
  address: '',
  linkedinUrl: '',
  githubUrl: '',
  xUrl: '',
  websiteUrl: '',
  // What a browser sends when no file was chosen.
  resume: new File([], ''),
  coverLetter: '',
  consent: 'on',
}

const problems = (changes: Partial<FormSettings>, input: object) =>
  applicationSchema({ ...settings, ...changes }, false)
    .safeParse({ ...empty, ...input })
    .error?.issues.map((issue) => issue.path[0])

describe('attachmentProblem', () => {
  const files = (count: number, size = 1) =>
    Array.from({ length: count }, () => ({ name: 'cv.PDF', size }))

  it('allows 20 files of 10 MB together', () => {
    expect(attachmentProblem([])).toBeUndefined()
    expect(attachmentProblem(files(20))).toBeUndefined()
    expect(attachmentProblem(files(2, MAX_RESUME_BYTES / 2))).toBeUndefined()
  })

  it.each([
    [[{ name: 'a.png', size: 1 }], 'a.png is not a PDF, DOC or DOCX file.'],
    [[{ name: 'pdf.toString', size: 1 }], /is not a PDF/],
    [[{ name: 'a.doc', size: 0 }], 'a.doc is empty.'],
    [files(21), 'Attach at most 20 files.'],
    [[...files(1, MAX_RESUME_BYTES), ...files(1)], /larger than 10 MB/],
  ])('says what is wrong', (list, message) => {
    const problem = attachmentProblem(list)
    expect(problem).toMatch(message)
    expect(isAboutAttachments(problem!)).toBe(true)
  })

  it('knows what the server says about files', () => {
    expect(isAboutAttachments(isWrongContent('a.pdf'))).toBe(true)
    expect(isAboutAttachments(isGone('a.pdf'))).toBe(true)
    expect(isAboutAttachments(isChanged('a.pdf'))).toBe(true)
    expect(isAboutAttachments('Sample candidates never get emails.')).toBe(
      false,
    )
  })
})

it('files travel in their places in a form', async () => {
  const own = new File(['x'], 'b.pdf')
  const id = crypto.randomUUID()
  const list = [
    { id, name: 'a.pdf', size: 1 },
    { id: 'new-1', name: 'b.pdf', size: 1, file: own },
    { id, name: 'c.pdf', size: 1 },
  ]
  const read = readForm(await toForm({ list })) as { list: unknown[] }
  expect(read.list.map((item) => attachmentSchema.parse(item))).toEqual([
    { id, name: 'a.pdf' },
    { name: 'b.pdf', file: own },
    { id, name: 'c.pdf' },
  ])
  // Not something that the browser only says is a file.
  expect(attachmentSchema.safeParse({ name: 'x', file: 7 }).success).toBe(false)
})

describe('applicationSchema', () => {
  it('turns empty optional fields into null', () => {
    expect(applicationSchema(settings, false).parse(empty)).toMatchObject({
      phone: null,
      pronouns: null,
      birthDate: null,
      address: null,
      linkedinUrl: null,
      githubUrl: null,
      xUrl: null,
      websiteUrl: null,
      resume: null,
      coverLetter: null,
    })
  })

  it('insists on required fields', () => {
    expect(
      problems(all('required'), {
        fullName: ' ',
        email: 'x',
        consent: undefined,
        resume: undefined,
      }),
    ).toEqual(['fullName', 'email', ...keysOf(formFields), 'consent'])
  })

  it('needs the box to be kept only when it is mandatory', () => {
    const parse = (mustBeKept: boolean, retentionConsent?: string) =>
      applicationSchema(settings, mustBeKept).safeParse({
        ...empty,
        retentionConsent,
      })
    expect(parse(false).success).toBe(true)
    expect(parse(false, 'on').data?.retentionConsent).toBe('on')
    expect(parse(true, 'on').success).toBe(true)
    expect(parse(true).error?.issues[0]?.message).toBe(
      'Tick this box to apply.',
    )
  })

  it('needs nothing for hidden fields, and ignores what is sent', () => {
    const schema = applicationSchema(all('hidden'), false)
    const visible = { fullName: 'Ada', email: 'ada@example.com', consent: 'on' }
    const result = {
      ...visible,
      ...Object.fromEntries(
        keysOf(formFields).map((field) => [field, null] as const),
      ),
    }
    expect(schema.parse(visible)).toEqual(result)
    expect(
      schema.parse({
        ...visible,
        phone: '1',
        pronouns: 'she/her',
        birthDate: '3000-01-01',
        address: 'Main Street 1',
        githubUrl: 'github.com/ada',
        xUrl: 'nonsense',
        websiteUrl: 'example.com',
        resume: new File(['x'], 'x.exe'),
      }),
    ).toEqual(result)
  })

  it('accepts web addresses without https, but no other links', () => {
    const parse = (linkedinUrl: string) =>
      applicationSchema(settings, false).safeParse({ ...empty, linkedinUrl })
        .data?.linkedinUrl
    expect(parse('linkedin.com/in/ada')).toBe('https://linkedin.com/in/ada')
    expect(parse('HTTP://example.com')).toBe('HTTP://example.com')
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ada']) {
      expect(parse(bad), bad).toBeUndefined()
    }
  })

  it.each(['required', 'optional'] as const)(
    'says what a web address looks like when it is %s',
    (setting) => {
      const { error } = applicationSchema(
        { ...settings, xUrl: setting },
        false,
      ).safeParse({ ...empty, xUrl: 'ada' })
      expect(error?.issues.map(({ message }) => message)).toEqual([
        'Enter a web address, such as https://example.com.',
      ])
    },
  )

  it('accepts only days between 1900 and today', () => {
    for (const day of ['1900-01-01', '1990-03-04', today()])
      expect(problems({}, { birthDate: day }), day).toBeUndefined()
    for (const day of [
      '1899-12-31',
      today(2),
      '12026-01-01',
      '1990-02-30',
      '4 March 1990',
      'incomplete',
    ]) {
      expect(problems({}, { birthDate: day }), day).toEqual(['birthDate'])
      const person = { ...empty, location: '', birthDate: day }
      expect(candidateSchema.safeParse(person).success, day).toBe(false)
    }
  })

  describe('on the last day of a year', () => {
    afterEach(() => {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    })

    it.each([
      ['server also accepts the day after', '2027-01-01', '2027-01-02'],
      ['browser accepts nothing after', '2026-12-31', '2027-01-01'],
    ])('the %s its own today', (where, last, tooLate) => {
      vi.useFakeTimers({ now: new Date(2026, 11, 31, 23, 59) })
      if (where.startsWith('browser')) vi.stubGlobal('document', {})
      const person = { ...empty, location: '', sourceId: '' }
      for (const schema of [
        applicationSchema(settings, false),
        applicationSchema(all('required'), false).pick({ birthDate: true }),
        candidateSchema,
        addCandidateSchema,
      ]) {
        const parse = (birthDate: string) =>
          schema.safeParse({ ...person, birthDate })
        expect(parse('2026-12-31').success).toBe(true)
        expect(parse(last).success).toBe(true)
        expect(
          parse(tooLate).error?.issues.map(({ message }) => message),
        ).toEqual(['Enter a date between 1900 and today.'])
      }
    })
  })

  it('limits the pronouns and the address, with a line break as one', () => {
    const address = `${'a'.repeat(149)}\r\n${'b'.repeat(150)}`
    expect(
      applicationSchema(settings, false).parse({ ...empty, address }).address,
    ).toBe(address.replace('\r', ''))
    expect(problems({}, { address: `${address}b` })).toEqual(['address'])
    expect(problems({}, { pronouns: 'a'.repeat(40) })).toBeUndefined()
    expect(problems({}, { pronouns: 'a'.repeat(41) })).toEqual(['pronouns'])
  })

  it('accepts only documents of up to 10 MB', () => {
    expect(problems({}, { resume: new File(['x'], 'CV.PDF') })).toBeUndefined()
    expect(problems({}, { resume: new File(['x'], 'cv.txt') })).toEqual([
      'resume',
    ])
    const large = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'cv.pdf')
    expect(problems({}, { resume: large })).toEqual(['resume'])
  })
})

it('answersSchema follows the type of each question', () => {
  const question = (
    id: string,
    type: Question['type'],
    required: boolean,
  ): Question => ({
    id,
    label: id,
    type,
    required,
    options: type === 'single_select' ? ['a', 'b'] : [],
  })
  const schema = answersSchema([
    question('pick', 'single_select', true),
    question('maybe', 'yes_no', false),
    question('site', 'url', false),
    question('why', 'long_text', true),
  ])
  expect(
    schema.parse({ pick: 'b', maybe: '', site: 'x.com', why: 'y', extra: '1' }),
  ).toEqual({ pick: 'b', maybe: null, site: 'https://x.com', why: 'y' })
  expect(
    schema
      .safeParse({ pick: 'c', maybe: 'perhaps', site: '', why: ' ' })
      .error?.issues.map((issue) => issue.path[0]),
  ).toEqual(['pick', 'maybe', 'why'])
})

it('averages the stars of a trait to one decimal, a half up', () => {
  const of = (...stars: (number | null)[]) =>
    traitAverages(
      stars.map((value) => ({
        ratings: [{ trait: 'Speed', stars: value, note: 'Hm' }],
      })),
      [],
    ).map(({ average, count }) => [`${average} of 5`, count])
  expect(of(5, 4, 4)).toEqual([['4.3 of 5', 3]])
  expect(of(5, 4)).toEqual([['4.5 of 5', 2]])
  expect(of(4, 4, 4, 5)).toEqual([['4.3 of 5', 4]])
  expect(of(4, 4)).toEqual([['4 of 5', 2]])
  // Only a note.
  expect(of(5, 4, 4, null)).toEqual([['4.3 of 5', 3]])
  expect(of(null)).toEqual([])
})

it('has the traits of the scorecard first, then as they appear', () => {
  const rate = (...traits: string[]) => ({
    ratings: traits.map((trait) => ({ trait, stars: 3, note: '' })),
  })
  expect(
    traitAverages(
      [rate('Taste', 'speed', 'Care'), rate('Style', 'Speed')],
      ['Speed', 'Nobody', 'Care'],
    ).map(({ trait }) => trait),
  ).toEqual(['Speed', 'Care', 'Taste', 'speed', 'Style'])
})

describe('filters in an address', () => {
  const tag = crypto.randomUUID()
  const wrong = {
    q: 42,
    status: ['hired', 'bogus', 'hired'],
    tag: ['x', tag],
    stage: 'Offer',
    source: ['team', 7],
    from: '2026-02-30',
    to: '0002-01-01',
    review: [4, '4'],
    interview: null,
  }

  it('leave out what means nothing', () => {
    expect(applicationFilterSchema.parse(wrong)).toEqual({
      ...noFilter,
      q: '42',
      status: ['hired'],
      tag: [tag],
      stage: ['Offer'],
      source: ['team'],
      review: ['4'],
    })
    expect(isFiltered(noFilter)).toBe(false)
    expect(isFiltered({ ...noFilter, timeZone: 'UTC' })).toBe(false)
    expect(isFiltered({ jobId: undefined })).toBe(false)
    expect(isFiltered({ from: '2026-02-03' })).toBe(true)
  })

  it('can be a single number', () => {
    for (const schema of [applicationFilterSchema, exportFilterSchema])
      expect(schema.parse({ stage: 2024, review: 1 })).toEqual({
        ...noFilter,
        stage: ['2024'],
        review: ['1'],
      })
    expect(applicationFilterSchema.parse({ review: 9 })).toEqual(noFilter)
    expect(exportFilterSchema.safeParse({ review: 9 }).success).toBe(false)
  })

  it('are refused for a download', () => {
    for (const [key, value] of Object.entries(wrong))
      expect(exportFilterSchema.safeParse({ [key]: value }).success).toBe(
        key === 'q' || key === 'stage',
      )
    expect(exportFilterSchema.parse(noFilter)).toEqual(noFilter)
  })
})
