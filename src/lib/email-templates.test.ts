import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  emailSchema,
  fillTemplate,
  findMentions,
  firstName,
  matchingPlaceholders,
  replySubject,
  scheduledEmailSchema,
  sendAtSchema,
  signatureSchema,
  templateSchema,
} from './email-templates.ts'

it.each([
  ['Your interview', 'Re: Your interview'],
  ['Re: Your interview', 'Re: Your interview'],
  ['RE:re : Your interview', 'Re: Your interview'],
  ['Regarding: you', 'Re: Regarding: you'],
  ['[External] Hi', 'Re: (External) Hi'],
  ['', ''],
  ['Re: ', ''],
])('answers "%s" with "%s"', (subject, answer) => {
  expect(replySubject(subject)).toBe(answer)
})

it('answers any subject with one that can be sent', () => {
  const subject = replySubject(`[a] ${'b'.repeat(1000)}`)
  expect(emailSchema.safeParse({ subject, body: 'x' }).success).toBe(true)
})

it('fills in each placeholder once', () => {
  expect(
    fillTemplate('[ First Name ], [job title], [full name] [other]', {
      candidate_first_name: '[job title]',
      candidate_full_name: 'Ada Lovelace',
      job_title: '$& Cook',
      company_name: 'Acme',
    }),
  ).toBe('[job title], $& Cook, Ada Lovelace [other]')
})

it.each([
  // "|" is the cursor.
  ['Hi [|', ['first name', 'full name', 'job title', 'company']],
  ['Hi [| and [company]', ['first name', 'full name', 'job title', 'company']],
  ['Hi [F|, bye', ['first name', 'full name']],
  ['Hi [xyz|', []],
  ['Hi [first name]|', undefined],
  ['Hi [fir|st name]', undefined],
  ['Hi [\n|', undefined],
  ['Hi |', undefined],
])('offers placeholders for %j', (marked, names) => {
  const cursor = marked.indexOf('|')
  const found = matchingPlaceholders(marked.replace('|', ''), 3, cursor)
  expect(found?.map(({ name }) => name)).toEqual(names)
})

it.each([
  ['Ada Lovelace', 'Ada'],
  ['  Jean-Luc  Picard', 'Jean-Luc'],
  ['Zoë', 'Zoë'],
  ['李雷', '李雷'],
  ['O’Brien', 'O’Brien'],
  // What a stranger could use to send someone a link.
  ['evil.example now', 'there'],
  ['https://evil.example', 'there'],
  ['x'.repeat(41), 'there'],
  ['', 'there'],
])('greets %j as %j', (name, first) => {
  expect(firstName(name)).toBe(first)
})

it('a signature is any text of at most 500 characters', () => {
  const parse = (signature: string) =>
    signatureSchema.safeParse({ signature }).data?.signature
  expect(parse(' \n ')).toBe('')
  expect(parse('Ada\n<b> [nme]')).toBe('Ada\n<b> [nme]')
  expect(parse('x'.repeat(500))).toHaveLength(500)
  expect(parse('x'.repeat(501))).toBeUndefined()
})

describe('template rules', () => {
  it('names unknown placeholders', () => {
    const result = emailSchema.safeParse({ subject: 'x', body: 'Hi [nme]' })
    expect(result.error?.issues[0]?.message).toBe(
      "HirePug can't fill in [nme].",
    )
  })

  it('allows only custom templates to be empty', () => {
    const empty = { name: 'x', subject: '', body: '' }
    expect(templateSchema('custom').safeParse(empty).success).toBe(true)
    expect(templateSchema('rejection').safeParse(empty).success).toBe(false)
  })
})

describe('findMentions', () => {
  const team = ['Ann Lee', 'Ann Smith', 'Bob Ray', 'J. (Jo) Doe', 'Bo'].map(
    (name) => ({ name, onTeam: name.startsWith('Ann') }),
  )
  it.each([
    ['ask @Ann Lee, please', ['Ann Lee']],
    ['ask @ann smith', ['Ann Smith']],
    // Two people are called Ann.
    ['ask @Ann', []],
    ['@Bob and @Bob Ray.', ['Bob Ray']],
    ['@Bobby', []],
    ['mail bob@bob.example or x.@Bo', []],
    ['(@J. (Jo) Doe)', ['J. (Jo) Doe']],
    ['@Bo @Bob', ['Bob Ray', 'Bo']],
    ['ask @team', ['Ann Lee', 'Ann Smith']],
    ['@Team, please look', ['Ann Lee', 'Ann Smith']],
    ['(@everyone)', team.map(({ name }) => name)],
    ['@EVERYONE!', team.map(({ name }) => name)],
    ['@teams, @everyones, mail@team.example, team, everyone', []],
    ['@team and @Ann Lee', ['Ann Lee', 'Ann Smith']],
    ['https://example.com/@team/post', []],
    ['https://example.com/@Bob', []],
    ['Ann/@Bob, x-@team', []],
    ['@Bob@team', ['Bob Ray']],
    ['"@Bob"', ['Bob Ray']],
    ["'@Bob' [@Bo]", ['Bob Ray', 'Bo']],
    ['“@Bob” ‘@Bo’', ['Bob Ray', 'Bo']],
    ['Hello\n@Bob', ['Bob Ray']],
    ['@Bob,@Bo', ['Bob Ray', 'Bo']],
    ['@Bob;@Bo', ['Bob Ray', 'Bo']],
    ['@Ann Lee,@Bob', ['Ann Lee', 'Bob Ray']],
    ['@Bob,@team', ['Ann Lee', 'Ann Smith', 'Bob Ray']],
    ['@Bob;@everyone', team.map(({ name }) => name)],
  ])('%s', (note, names) => {
    expect(findMentions(note, team).map((person) => person.name)).toEqual(names)
  })

  it('keeps the names of the groups for them', () => {
    const rocket = { name: 'Team Rocket', onTeam: false }
    const solo = { name: 'Everyone', onTeam: false }
    const people = [...team, rocket, solo]
    expect(findMentions('@Team Rocket', people)).toEqual([rocket])
    expect(findMentions('@team', people)).toEqual(team.slice(0, 2))
    expect(findMentions('@everyone', people)).toEqual(people)
  })
})

describe('the time of a scheduled email', () => {
  const at = (now: string) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) })
    onTestFinished(() => {
      vi.useRealTimers()
    })
  }
  const parse = (date: string, time: string, zone = 'Asia/Kolkata') =>
    scheduledEmailSchema(zone).safeParse({
      subject: 'x',
      body: 'x',
      date,
      time,
    })

  it('is in the zone of whoever writes', () => {
    at('2026-12-28T20:00:00Z')
    expect(parse('2026-12-30', '09:00').data).toEqual({
      subject: 'x',
      body: 'x',
      sendAt: new Date('2026-12-30T03:30:00Z'),
    })
  })

  it.each([
    // It is 01:30 on the 29th there.
    ['2026-12-28', '23:00', 'date', 'Choose a time in the future.'],
    ['2026-12-29', '01:30', 'time', 'Choose a time in the future.'],
    ['2027-12-30', '09:00', 'date', 'Choose a date at most a year from now.'],
    ['', '09:00', 'date', 'Choose a date.'],
    ['2027-02-30', '09:00', 'date', 'Choose a date.'],
    ['2026-12-30', '', 'time', 'Choose a time.'],
  ])('is refused: %s %s', (date, time, field, message) => {
    at('2026-12-28T20:00:00Z')
    expect(parse(date, time).error?.issues).toMatchObject([
      { path: [field], message },
    ])
  })

  it('is checked by the server too', () => {
    at('2026-12-28T20:00:00Z')
    const accepts = (value: unknown) => sendAtSchema.safeParse(value).success
    expect(accepts(new Date('2026-12-28T20:01:00Z'))).toBe(true)
    expect(accepts(new Date('2027-12-28T20:00:00Z'))).toBe(true)
    for (const value of [
      new Date('2026-12-28T20:00:00Z'),
      new Date('2027-12-28T20:01:00Z'),
      new Date(''),
      '',
      '2026-12-30T09:00:00Z',
      undefined,
    ])
      expect(accepts(value)).toBe(false)
  })
})
