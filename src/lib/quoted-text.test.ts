import { expect, it } from 'vitest'
import { splitQuote } from './quoted-text.ts'

const own = 'Yes, that works.\n\nAnn\n'

it.each([
  [
    'Gmail, with a wrapped introduction',
    `\nOn Fri, Apr 3, 2026 at 10:13 PM Olga Owner <reply@reply.example.com>\nwrote:\n\n> Hi Ann,\n>\n> Are you free?\n`,
  ],
  [
    'Gmail, wrapped inside the address',
    `\nOn Fri, Apr 3, 2026 at 10:13 PM Olga <\nreply@reply.example.com> wrote:\n> Hi Ann,`,
  ],
  [
    'Apple Mail',
    `\n> On 3 Apr 2026, at 22:13, Olga Owner <reply@reply.example.com> wrote:\n> \n> Hi Ann,\n\n`,
  ],
  [
    'Apple Mail, with the introduction outside',
    `\nOn 3 Apr 2026, at 22:13, Olga Owner wrote:\n\n> Hi Ann,\n\n> Bye`,
  ],
  [
    'Outlook',
    `\n________________________________\nFrom: Olga Owner <reply@reply.example.com>\nSent: Friday, April 3, 2026 10:13 PM\nTo: Ann One <ann@example.com>\nSubject: Your interview\n\nHi Ann,`,
  ],
  [
    'Outlook, with Cc',
    `\nFrom: Olga\nSent: Friday\nTo: Ann\nCc: Ben\nSubject: Your interview\n\nHi Ann,`,
  ],
  ['an old Outlook', `\n-----Original Message-----\nFrom: Olga\n\nHi Ann,`],
  [
    'Dutch',
    `\nOp vr 3 apr 2026 om 22:13 schreef Olga Owner <reply@reply.example.com>:\n\n> Hoi Ann,`,
  ],
  [
    'Dutch, wrapped',
    `\nOp vr 3 apr 2026 om 22:13 schreef Olga Owner <\nreply@reply.example.com>:\n\n> Hoi Ann,`,
  ],
  [
    'French',
    `\nLe ven. 3 avr. 2026 à 22:13, Olga Owner <reply@reply.example.com> a écrit :\n\n> Bonjour Ann,`,
  ],
  [
    'someone with a full stop in their name',
    `\nOn 3 Apr 2026, J. Smith wrote:\n> Hi Ann,`,
  ],
  ['the reader, by "you"', `\nOn 3 Apr. 2026, you wrote:\n> Hi Ann,`],
  [
    'the reader, after "a.m."',
    `\nOn 3 Apr 2026 at 10:13 a.m. you wrote:\n> Hi Ann,`,
  ],
  [
    'text that was HTML',
    `On Fri, Apr 3, 2026 at 10:13 PM Olga Owner <reply@reply.example.com> wrote:\nHi Ann,\nAre you free?`,
  ],
  [
    'text that was HTML, with an older one from Outlook',
    `On 3 Apr 2026, Olga wrote:\nHi Ann,\n\n-----Original Message-----\nFrom: Ann\n\nHi`,
  ],
])('folds the quote of %s', (_, quote) => {
  const parts = splitQuote(own + quote)
  expect(parts.text.trim()).toBe(own.trim())
  expect(parts.quote.trim()).toBe(quote.trim())
  expect(parts.text + parts.quote).toBe(own + quote)
})

it.each([
  ['no quote', own],
  ['nothing', ''],
  ['only a quote', '> Hi Ann,\n> Bye'],
  ['only a quote with its introduction', 'On 3 Apr 2026 Olga wrote:\n> Hi'],
  ['only an old email', '-----Original Message-----\nFrom: Olga\n\nHi'],
  [
    'answers between quoted lines',
    'On 3 Apr 2026, at 22:13, Olga wrote:\n> Are you free?\nYes\n> Where?\nBerlin',
  ],
  ['an own line that looks like one', 'On Monday I wrote:\nplease call me'],
  ['a few words of Outlook', 'From: Berlin\nTo: Paris\nby train'],
])('folds nothing with %s', (_, body) => {
  expect(splitQuote(body)).toEqual({ text: body, quote: '' })
})

it('keeps what was written above a quote', () => {
  const answers =
    'I am free on 3 May 2026\n<ann@example.com>\nMy answer to your question:\n'
  expect(splitQuote(`${answers}> Are you free?`)).toEqual({
    text: answers,
    quote: '> Are you free?',
  })
  const introduction = 'On 3 Apr 2026, Olga <olga@example.com> wrote:\n'
  expect(splitQuote(`Free at 10:00\n${introduction}> When?`).text).toBe(
    'Free at 10:00\n',
  )
  // The last quoted lines have no answer below them.
  expect(splitQuote('> When?\nMonday\n> Where?')).toEqual({
    text: '> When?\nMonday\n',
    quote: '> Where?',
  })
})

it.each([
  'I can do Thursday at 14:00. About your question:',
  'Please use new@example.com from now on. You asked:',
  'On Thursday at 14:00 I can. You wrote:',
  'On Thursday at 14:00 I can. In your email you wrote:',
  'On Monday I am away.\nOn Thursday at 14:00 I can. In your email you wrote:',
  'On Thursday at 14:00 I can. In your\nemail you wrote:',
])('keeps an own line right above a quote: %s', (line) => {
  const text = `Hi Olga,\n\n${line}\n`
  const quote = '> Where do you live?'
  expect(splitQuote(text + quote)).toEqual({ text, quote })
})

it.each([
  '>',
  ' ',
  '\n',
  '>\n',
  ' \n',
  'On ',
  'On \n',
  'On 2026 <@',
  '<@',
  '-',
  '_\n',
  'From:\n',
  'From:\nSent:\nTo:\n',
  '*',
  ':',
  '1',
  '. ',
])('is quick with 100,000 characters of %j', (part) => {
  const body = part.repeat(Math.ceil(100_000 / part.length))
  const start = performance.now()
  for (const text of [body, `a\n${body}`, `${body}:\n> a`]) {
    const { text: before, quote } = splitQuote(text)
    expect(before + quote).toBe(text)
  }
  expect(performance.now() - start).toBeLessThan(1000)
})
