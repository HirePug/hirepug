import { inspect } from 'node:util'
import { DrizzleQueryError } from 'drizzle-orm/errors'
import { afterEach, expect, it, vi } from 'vitest'
import { logError } from './log-error.ts'

const log = vi.spyOn(console, 'error').mockReturnValue()
afterEach(() => log.mockClear())

const failedQuery = (cause?: Error) =>
  new DrizzleQueryError('select $1', ['ada@stable.com'], cause)
const query = failedQuery(new Error('relation "session" does not exist'))

const circular = new Error('a')
circular.cause = new Error('b', { cause: circular })

it.each<[string, unknown, string]>([
  ['a failed query', query, 'relation "session" does not exist'],
  [
    'an error caused by one, however deep',
    new Error('a', { cause: new Error('b', { cause: query }) }),
    'relation "session" does not exist',
  ],
  [
    'an error with its text',
    new Error(query.message, { cause: query }),
    'relation "session" does not exist',
  ],
  ['its text', `Error: ${query.message}`, 'Error: a query failed'],
  ['one without a reason', failedQuery(), 'a query failed'],
  ['one with an empty reason', failedQuery(new Error('')), 'a query failed'],
  ['one in an object', { a: { b: [{ error: query }] } }, 'a query failed'],
  [
    'one in a list',
    new AggregateError([new Error('a'), query], 'b'),
    'a query failed',
  ],
  [
    'its text as a cause',
    new Error('a', { cause: query.message }),
    'a query failed',
  ],
])('logs of %s only what the database said', (_, error, reason) => {
  logError('[x]', error)
  expect(log.mock.calls).toEqual([['[x]', reason]])
  expect(inspect(log.mock.calls, { depth: null })).not.toContain('ada@')
})

it.each([
  ['an error', new Error('a', { cause: new Error('b') })],
  ['an error that causes itself', circular],
  ['a text', 'something failed'],
  ['an object', { status: 500 }],
  ['nothing', undefined],
])('logs %s without a failed query as it is', (_, error) => {
  logError('[x]', error)
  expect(log).toHaveBeenCalledOnce()
  expect(log.mock.calls[0]![1]).toBe(error)
})
