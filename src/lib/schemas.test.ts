import { describe, expect, it } from 'vitest'
import {
  careersSettingsSchema,
  localPathSchema,
  retentionConsentSchema,
  retentionSchema,
  slugSchema,
  slugify,
  updateOrganizationSchema,
} from './schemas.ts'

describe('slugSchema', () => {
  it.each(['acme', 'acme-2', 'a1'])('accepts %s', (slug) => {
    expect(slugSchema.safeParse(slug).success).toBe(true)
  })
  it.each(['a', 'Acme', 'a--b', '-acme', 'acme-', 'a b', 'a/b', 'jobs', 'api'])(
    'rejects %s',
    (slug) => {
      expect(slugSchema.safeParse(slug).success).toBe(false)
    },
  )
})

it('slugify makes a valid address from a company name', () => {
  expect(slugify('  Café & Söhne GmbH! ')).toBe('cafe-sohne-gmbh')
  expect(slugify(`${'a'.repeat(47)} b`)).toBe('a'.repeat(47))
})

it('localPathSchema only allows paths on this site', () => {
  expect(localPathSchema.safeParse('/invite/1?a=b').success).toBe(true)
  for (const path of [
    '//evil.com',
    '/\\evil.com',
    '/\t/evil.com',
    '/\n/evil.com',
    'https://evil.com',
    '',
  ]) {
    expect(localPathSchema.safeParse(path).success).toBe(false)
  }
})

it('only allows http and https websites', () => {
  const website = updateOrganizationSchema.shape.website
  expect(website.safeParse('').success).toBe(true)
  expect(website.safeParse('https://example.com').success).toBe(true)
  expect(website.safeParse('javascript:alert(1)').success).toBe(false)
})

it.each(['linkedinUrl', 'xUrl', 'instagramUrl', 'facebookUrl'] as const)(
  'only takes a web address for %s',
  (key) => {
    const takes = (url: string) =>
      careersSettingsSchema.partial().safeParse({ [key]: url }).success
    const address = 'https://linkedin.com/company/'
    expect(takes('')).toBe(true)
    expect(takes(address.padEnd(200, 'a'))).toBe(true)
    expect(takes(address.padEnd(201, 'a'))).toBe(false)
    expect(takes('javascript:alert(1)')).toBe(false)
    expect(takes('@acme')).toBe(false)
  },
)

it('takes an email for job boards, or none', () => {
  const { jobBoardEmail } = careersSettingsSchema.shape
  const long = (parts: number) => `a@${'b.'.repeat(parts)}com`
  expect(jobBoardEmail.parse('  ')).toBe('')
  expect(jobBoardEmail.parse(' hiring@example.com ')).toBe('hiring@example.com')
  expect(jobBoardEmail.parse(long(97))).toHaveLength(199)
  const problem = (text: string) =>
    jobBoardEmail.safeParse(text).error?.issues[0]?.message
  expect(problem('abc')).toBe('Enter a valid email address.')
  expect(problem('a@b.com\n<c>')).toBe('Enter a valid email address.')
  expect(problem(long(98))).toBe('Use at most 200 characters.')
})

it('time limits need a number of days with and without consent', () => {
  expect(retentionSchema.parse(null)).toBeNull()
  const limits = { withConsent: 1, withoutConsent: 3650 }
  expect(retentionSchema.parse(limits)).toEqual(limits)
  for (const days of [0, -5, 1.5, 3651, Infinity, '30', null, undefined]) {
    for (const key of ['withConsent', 'withoutConsent']) {
      const { error } = retentionSchema.safeParse({ ...limits, [key]: days })
      expect(error?.issues[0]?.message).toMatch(/^Enter a number of days/)
    }
  }
})

it('the text of the box to be kept is one line, with a default', () => {
  const { text } = retentionConsentSchema.shape
  expect(text.parse(' Keep \n me ')).toBe('Keep me')
  expect(text.parse(' \n ')).toBe('Keep my details for future openings')
  expect(text.parse(`${'a'.repeat(300)} `)).toHaveLength(300)
  expect(text.safeParse('a'.repeat(301)).error?.issues[0]?.message).toBe(
    'Use at most 300 characters.',
  )
})
