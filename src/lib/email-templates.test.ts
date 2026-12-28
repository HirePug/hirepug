import { describe, expect, it } from 'vitest'
import {
  emailSchema,
  fillTemplate,
  findMentions,
  firstName,
  matchingPlaceholders,
  replySubject,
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
