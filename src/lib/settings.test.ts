import { describe, expect, it } from 'vitest'
import {
  auditGroupOf,
  auditGroups,
  auditTypes,
  describeAudit,
} from './audit.ts'
import {
  daysOf,
  hexOf,
  isWebAddress,
  takesWhiteText,
  withProtocol,
} from './settings.ts'

it.each([
  ['#2c715f', '#2C715F'],
  [' 2c715f ', '#2C715F'],
  ['#fc0', '#FFCC00'],
  ['#2c715', null],
  ['red', null],
])('reads the colour %j as %j', (text, hex) => {
  expect(hexOf(text)).toBe(hex)
})

it('puts dark text on light colours', () => {
  expect(takesWhiteText('#2C715F')).toBe(true)
  expect(takesWhiteText('#1D5BD0')).toBe(true)
  expect(takesWhiteText('#FFCC00')).toBe(false)
  expect(takesWhiteText('#FFFFFF')).toBe(false)
})

describe('web addresses', () => {
  it.each(['', 'example.com', 'https://example.com/privacy', 'HTTP://a.io'])(
    'accepts %j',
    (text) => expect(isWebAddress(text)).toBe(true),
  )
  it.each(['example', 'ftp://example.com', 'a b.com', 'https://x.c'])(
    'refuses %j',
    (text) => expect(isWebAddress(text)).toBe(false),
  )
  it('adds https:// only where it is missing', () => {
    expect(withProtocol(' example.com ')).toBe('https://example.com')
    expect(withProtocol('http://example.com')).toBe('http://example.com')
    expect(withProtocol('  ')).toBe('')
  })
})

it.each([
  ['90', 90],
  ['90 days', 90],
  ['1 day', 1],
  ['', null],
  ['-3', null],
  ['3 weeks', null],
])('reads %j as %j days', (text, days) => {
  expect(daysOf(text)).toBe(days)
})

describe('audit log', () => {
  it('puts every type in exactly one filter', () => {
    const grouped = Object.values(auditGroups).flat()
    expect([...grouped].sort()).toEqual([...auditTypes].sort())
    expect(auditGroupOf('member_removed')).toBe('Role changes')
  })

  it('describes entries as the design does', () => {
    expect(
      describeAudit('role_changed', {
        member: 'Tom',
        from: 'admin',
        to: 'owner',
      }),
    ).toBe('Made Tom an owner')
    expect(describeAudit('candidates_expired', { count: 6 })).toBe(
      'Deleted 6 candidates automatically',
    )
    expect(
      describeAudit('csv_exported', {
        kind: 'candidates',
        count: 25,
        job: 'Design Intern',
      }),
    ).toBe('Exported 25 candidates from Design Intern as CSV')
    expect(
      describeAudit('csv_exported', { kind: 'candidates', count: 1 }),
    ).toBe('Exported 1 candidate as CSV')
    const domain = 'jobs.acme.com'
    expect(
      auditGroups['Careers domain'].map((type) =>
        describeAudit(type, { domain }),
      ),
    ).toEqual([
      'Added the careers domain jobs.acme.com',
      'Removed the careers domain jobs.acme.com',
      'Verified the careers domain jobs.acme.com',
      'The careers domain jobs.acme.com is no longer verified',
    ])
  })
})
