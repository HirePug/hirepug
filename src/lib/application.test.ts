import { describe, expect, it } from 'vitest'
import { answersSchema, applicationSchema } from './application.ts'
import type { FormSettings, Question } from './application.ts'

const settings: FormSettings = {
  resumeField: 'optional',
  phoneField: 'optional',
  linkedinField: 'optional',
  coverLetterField: 'optional',
}
const empty = {
  fullName: 'Ada',
  email: 'ada@example.com',
  phone: '',
  linkedinUrl: '',
  // What a browser sends when no file was chosen.
  resume: new File([], ''),
  coverLetter: '',
  consent: 'on',
}

const problems = (changes: Partial<FormSettings>, input: object) =>
  applicationSchema({ ...settings, ...changes })
    .safeParse({ ...empty, ...input })
    .error?.issues.map((issue) => issue.path[0])

describe('applicationSchema', () => {
  it('turns empty optional fields into null', () => {
    expect(applicationSchema(settings).parse(empty)).toMatchObject({
      phone: null,
      linkedinUrl: null,
      resume: null,
      coverLetter: null,
    })
  })

  it('insists on required fields', () => {
    expect(
      problems(
        {
          resumeField: 'required',
          phoneField: 'required',
          linkedinField: 'required',
          coverLetterField: 'required',
        },
        { fullName: ' ', email: 'x', consent: undefined, resume: undefined },
      ),
    ).toEqual([
      'fullName',
      'email',
      'phone',
      'linkedinUrl',
      'resume',
      'coverLetter',
      'consent',
    ])
  })

  it('needs nothing for hidden fields, and ignores what is sent', () => {
    const schema = applicationSchema({
      resumeField: 'hidden',
      phoneField: 'hidden',
      linkedinField: 'hidden',
      coverLetterField: 'hidden',
    })
    const visible = { fullName: 'Ada', email: 'ada@example.com', consent: 'on' }
    const result = {
      ...visible,
      phone: null,
      linkedinUrl: null,
      resume: null,
      coverLetter: null,
    }
    expect(schema.parse(visible)).toEqual(result)
    expect(
      schema.parse({
        ...visible,
        phone: '1',
        resume: new File(['x'], 'x.exe'),
      }),
    ).toEqual(result)
  })

  it('accepts web addresses without https, but no other links', () => {
    const parse = (linkedinUrl: string) =>
      applicationSchema(settings).safeParse({ ...empty, linkedinUrl }).data
        ?.linkedinUrl
    expect(parse('linkedin.com/in/ada')).toBe('https://linkedin.com/in/ada')
    expect(parse('HTTP://example.com')).toBe('HTTP://example.com')
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ada']) {
      expect(parse(bad), bad).toBeUndefined()
    }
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
