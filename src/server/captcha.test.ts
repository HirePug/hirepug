import { solveChallenge } from 'altcha-lib'
import type { Challenge, Solution } from 'altcha-lib/types'
import { deriveKey } from 'altcha-lib/algorithms/web/pbkdf2'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeChallenge, passesCaptcha } from '#/server/captcha.ts'
import { getDb } from '#/server/db/client.ts'
import { allowApplication } from '#/server/db/rate-limit.ts'
import { applicationAttempt } from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'

const env = getEnv()
const before = { ...env }

beforeEach(async () => {
  Object.assign(env, {
    CAPTCHA_DRIVER: 'altcha',
    ALTCHA_HMAC_KEY: 'only-for-tests-only-for-tests-only',
  })
  await getDb().delete(applicationAttempt)
})
afterEach(() => {
  vi.useRealTimers()
  Object.assign(env, before)
})

/** What the browser does with a new challenge. */
async function solved(): Promise<{ challenge: Challenge; solution: Solution }> {
  const challenge = (await makeChallenge())!
  const solution = (await solveChallenge({ challenge, deriveKey }))!
  return { challenge, solution }
}

const kept = async () =>
  (await getDb().select().from(applicationAttempt)).map((row) => row.ip)

it('takes a solution once, also from simultaneous requests', async () => {
  const answer = JSON.stringify(await solved())
  const results = await Promise.all(
    Array.from({ length: 6 }, () => passesCaptcha(answer)),
  )
  expect(results.filter(Boolean)).toHaveLength(1)
  expect(await passesCaptcha(answer)).toBe(false)

  // Written differently, or with another number, it is the same challenge.
  const { challenge, solution } = await solved()
  expect(await passesCaptcha(JSON.stringify({ challenge, solution }))).toBe(
    true,
  )
  expect(
    await passesCaptcha(
      JSON.stringify({ solution, more: 1, challenge }, undefined, 2),
    ),
  ).toBe(false)
})

it('refuses what is missing, made up, changed or signed with another key', async () => {
  const { challenge, solution } = await solved()
  const { parameters, signature } = challenge
  const change = (parts: Partial<Challenge['parameters']>) => ({
    challenge: { signature, parameters: { ...parameters, ...parts } },
    solution,
  })
  for (const wrong of [
    undefined,
    '',
    'nonsense',
    'null',
    '[]',
    '{}',
    new File(['{}'], 'solution.json'),
    ...[
      { challenge },
      { solution },
      { challenge: { parameters }, solution },
      { challenge: { signature: '', parameters }, solution },
      { challenge, solution: { ...solution, derivedKey: 'zz' } },
      { challenge, solution: { ...solution, derivedKey: '00'.repeat(32) } },
      { challenge, solution: { ...solution, counter: solution.counter + 1 } },
      { challenge, solution: { ...solution, counter: -1 } },
      change({ expiresAt: parameters.expiresAt! + 600 }),
      change({ expiresAt: undefined }),
      change({ cost: 1 }),
      change({ keyPrefix: '00' }),
      change({ nonce: 'x' }),
    ].map((answer) => JSON.stringify(answer)),
  ]) {
    expect(await passesCaptcha(wrong), String(wrong)).toBe(false)
  }
  env.ALTCHA_HMAC_KEY = 'another-key-another-key-another-key'
  const good = JSON.stringify({ challenge, solution })
  expect(await passesCaptcha(good)).toBe(false)
  expect(await kept()).toEqual([])

  // None of these used it up.
  env.ALTCHA_HMAC_KEY = 'only-for-tests-only-for-tests-only'
  expect(await passesCaptcha(good)).toBe(true)
})

it('refuses a solution when its challenge is ten minutes old', async () => {
  const answer = JSON.stringify(await solved())
  const now = Date.now()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now + 10 * 60_000)
  expect(await passesCaptcha(answer)).toBe(false)
  vi.setSystemTime(now + 8 * 60_000)
  expect(await passesCaptcha(answer)).toBe(true)
})

it('remembers a used solution until its challenge is too old, and nothing else', async () => {
  const { challenge, solution } = await solved()
  const answer = JSON.stringify({ challenge, solution })
  expect(await passesCaptcha(answer)).toBe(true)
  expect(await kept()).toEqual([`solution:${challenge.signature}`])
  const age = (minutes: number) =>
    getDb()
      .update(applicationAttempt)
      .set({ createdAt: new Date(Date.now() - minutes * 60_000) })

  await age(9.5)
  expect(await allowApplication('1.1.1.1')).toBe(true)
  expect(await passesCaptcha(answer)).toBe(false)
  await age(10.5)
  expect(await allowApplication('2.2.2.2')).toBe(true)
  expect(await kept()).toEqual(['2.2.2.2'])
})

it('gives no challenge and accepts everything when it is off', async () => {
  env.CAPTCHA_DRIVER = 'none'
  expect(await makeChallenge()).toBeUndefined()
  expect(await passesCaptcha(undefined)).toBe(true)
  expect(await kept()).toEqual([])
})
