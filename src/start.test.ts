import { expect, it, vi } from 'vitest'
import { startInstance } from './start.ts'

const method = vi.hoisted(() => ({ current: 'GET' }))
vi.mock('@tanstack/react-start/server', async (original) => ({
  ...(await original()),
  getRequest: () => new Request('http://localhost', { method: method.current }),
}))

const error = new Error('connect ECONNREFUSED 10.0.0.7:5432')

/** What the browser gets when a server function fails with `error`. */
async function thrown() {
  const { functionMiddleware } = await startInstance.getOptions()
  const server = functionMiddleware![0].options.server as unknown as (options: {
    next: () => never
  }) => Promise<unknown>
  return server({
    next: () => {
      throw error
    },
  }).catch((caught: unknown) => caught)
}

it('hides unworded errors of what loads, and leaves those of a change', async () => {
  const log = vi.spyOn(console, 'error').mockReturnValue()
  method.current = 'GET'
  expect(await thrown()).toEqual(
    new Error('Something went wrong. Please try again.'),
  )
  expect(log.mock.calls).toEqual([['[page]', error]])
  method.current = 'POST'
  expect(await thrown()).toBe(error)
})
