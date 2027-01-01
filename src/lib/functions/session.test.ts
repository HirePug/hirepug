import { notFound, redirect } from '@tanstack/react-router'
import { DrizzleQueryError } from 'drizzle-orm/errors'
import { afterEach, expect, it, vi } from 'vitest'
import { roleRefused } from '#/lib/jobs.ts'
import { forPage } from '#/lib/middleware.ts'
import { outdatedMessage } from '#/lib/page-organization.ts'
import { switchForAddress } from './session.ts'

const wanted = vi.hoisted(() => vi.fn<() => string>())
const change = vi.hoisted(() => vi.fn<() => void>())
vi.mock('@tanstack/react-start/server', async (original) => ({
  ...(await original()),
  getRequestHeaders: () => new Headers(),
}))
vi.mock('#/server/auth.ts', async (original) => ({
  ...(await original()),
  getAuth: () => ({
    api: { getSession: () => ({ user: { id: 'ada' }, session: {} }) },
  }),
}))
vi.mock('#/server/db/job-access.ts', async (original) => ({
  ...(await original()),
  findPageOrganization: wanted,
}))
vi.mock('#/server/db/organizations.ts', async (original) => ({
  ...(await original()),
  findMembership: () => ({ orgId: 'one' }),
  switchOrganization: change,
}))

const log = vi.spyOn(console, 'error').mockReturnValue()
afterEach(() => log.mockClear())
const hidden = /^Something went wrong\. Please try again\.$/

it('keeps a failed query of an address with an id from the browser and the log', async () => {
  wanted.mockImplementationOnce(() => {
    throw new DrizzleQueryError(
      'select $1',
      ['ada'],
      new Error('relation "member" does not exist'),
    )
  })
  await expect(switchForAddress({ jobId: 'x' })).rejects.toThrow(hidden)
  expect(log.mock.calls).toEqual([['[db]', 'relation "member" does not exist']])
})

it.each([
  'timeout exceeded when trying to connect',
  'connect ECONNREFUSED 10.0.0.7:5432',
])(
  'keeps "%s" from the browser while a page opens, and logs it',
  async (text) => {
    const error = new Error(text)
    wanted.mockReturnValueOnce('two')
    change.mockImplementationOnce(() => {
      throw error
    })
    await expect(switchForAddress({ jobId: 'x' })).rejects.toThrow(hidden)
    expect(log.mock.calls).toEqual([['[page]', error]])
  },
)

it.each<[string, unknown]>([
  ['a refusal of a page', new Error('Only owners and admins can do this.')],
  ['a refusal of something on it', new Error(roleRefused)],
  ['a tab that is for someone else', new Error(outdatedMessage)],
  ['a missing page', notFound()],
  ['another address', redirect({ to: '/sign-in' })],
])('leaves %s as it is while a page opens', (_, error) => {
  expect(forPage(error)).toBe(error)
  expect(log).not.toHaveBeenCalled()
})
