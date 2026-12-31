import { DrizzleQueryError } from 'drizzle-orm/errors'
import { expect, it, vi } from 'vitest'
import { switchForAddress } from './session.ts'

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
  findPageOrganization: () => {
    throw new DrizzleQueryError(
      'select $1',
      ['ada'],
      new Error('relation "member" does not exist'),
    )
  },
}))

it('keeps a failed query of an address with an id from the browser and the log', async () => {
  const log = vi.spyOn(console, 'error').mockReturnValue()
  await expect(switchForAddress({ jobId: 'x' })).rejects.toThrow(
    /^Something went wrong\. Please try again\.$/,
  )
  expect(log.mock.calls).toEqual([['[db]', 'relation "member" does not exist']])
})
