import { DrizzleQueryError } from 'drizzle-orm/errors'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { stopBoss } from './jobs/boss.ts'
import startup from './startup.ts'

vi.mock('./env.ts')
vi.mock('./jobs/boss.ts', () => ({
  startBoss: vi.fn(async () => {}),
  stopBoss: vi.fn(async () => {}),
}))

const consoleError = console.error
afterEach(() => {
  console.error = consoleError
})

/** What is still logged after startup. */
function logAfterStartup(...args: Array<unknown>) {
  const log = vi.fn()
  console.error = log
  startup({ hooks: { hook: vi.fn() } } as unknown as Parameters<
    typeof startup
  >[0])
  console.error(...args)
  return log.mock.calls
}

const closed = new DOMException('The connection was closed.', 'AbortError')

const tooLarge = 'Request body exceeded maxRequestBodySize'

describe.each([
  ['a connection that breaks off', closed],
  ['a body that is too large', new DOMException(tooLarge, 'AbortError')],
  ['a body that is too large, as an ordinary error', new Error(tooLarge)],
])('does not log %s', (_, error) => {
  it.each([
    ['by itself', [error]],
    ['after a text', ['# SERVER_ERROR: ', error]],
    ['as a cause', [new Error('Unhandled', { cause: error })]],
  ])('%s', (__, args) => {
    expect(logAfterStartup(...args)).toEqual([])
  })
})

it.each([
  ['an ordinary error', new Error('The connection was closed.')],
  [
    'another AbortError',
    new DOMException('The operation was aborted.', 'AbortError'),
  ],
  [
    'a TimeoutError',
    new DOMException('The connection was closed.', 'TimeoutError'),
  ],
  ['a plain text', 'AbortError: The connection was closed.'],
  ['a plain text about a large body', tooLarge],
])('still logs %s, unchanged', (_, error) => {
  const args = ['[test]', error, { status: 500 }]
  const [logged, ...rest] = logAfterStartup(...args)
  expect(rest).toEqual([])
  expect(logged).toHaveLength(args.length)
  args.forEach((arg, index) => expect(logged?.[index]).toBe(arg))
})

it('logs a failed query of a library without its values', () => {
  const query = new DrizzleQueryError(
    'select $1',
    ['ada@example.com'],
    new Error('no connections'),
  )
  expect(
    logAfterStartup(
      '# SERVER_ERROR: ',
      new Error('Unhandled', { cause: query }),
    ),
  ).toEqual([['# SERVER_ERROR: ', 'no connections']])
})

it('stops taking jobs as soon as shutdown begins', () => {
  const hook = vi.fn()
  startup({ hooks: { hook } } as unknown as Parameters<typeof startup>[0])
  const shutdown = hook.mock.calls.find(([name]) => name === 'shutdown')?.[1]
  const waitUntil = vi.fn()

  shutdown({ waitUntil })

  expect(stopBoss).toHaveBeenCalledOnce()
  expect(waitUntil).toHaveBeenCalledOnce()
})
