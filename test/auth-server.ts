import { AsyncResource } from 'node:async_hooks'
import { randomInt } from 'node:crypto'
import { inspect } from 'node:util'
import { expect, vi } from 'vitest'
import { getPool } from '#/server/db/client.ts'
import type { Env } from '#/server/env.ts'

const appUrl = 'http://localhost:3000'

export const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')

/** What Google and Microsoft say about a person. */
export function idToken(claims: object) {
  const encode = (part: object) =>
    Buffer.from(JSON.stringify(part)).toString('base64url')
  return `${encode({ alg: 'RS256' })}.${encode(claims)}.x`
}

/** A fresh server, because Better Auth reads its settings once. */
export async function startServer(settings: Partial<Env>) {
  vi.resetModules()
  const { getEnv } = await import('#/server/env.ts')
  Object.assign(getEnv(), {
    GOOGLE_CLIENT_ID: 'id',
    GOOGLE_CLIENT_SECRET: 'secret',
    MICROSOFT_CLIENT_ID: 'id',
    MICROSOFT_CLIENT_SECRET: 'secret',
    ...settings,
  })
  const { getAuth } = await import('#/server/auth.ts')
  const auth = getAuth()

  /** A request as a browser sends it, from a new address each time. */
  function request(path: string, body?: object, cookie = '') {
    return auth.handler(
      new Request(`${appUrl}/api/auth${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `10.1.${randomInt(256)}.${randomInt(1, 255)}`,
          Origin: appUrl,
          cookie,
        },
        body: body && JSON.stringify(body),
      }),
    )
  }

  /** Goes to the provider and back. Returns the address there, and where the
   * browser ends up. `answer` is all that it sees of that. */
  async function signInWith(provider: 'google' | 'microsoft', body: object) {
    const start = await request('/sign-in/social', {
      provider,
      callbackURL: '/dashboard',
      errorCallbackURL: '/sign-in?redirect=%2Finvite%2F1',
      ...body,
    })
    expect(start.status).toBe(200)
    const url = new URL(((await start.json()) as { url: string }).url)
    const back = await request(
      `/callback/${provider}?code=code&state=${url.searchParams.get('state')}`,
      undefined,
      cookiesOf(start),
    )
    return {
      url,
      location: back.headers.get('location'),
      cookie: cookiesOf(back),
      answer: { status: back.status, headers: [...back.headers] },
    }
  }

  return {
    auth,
    request,
    google: (body: object = {}) => signInWith('google', body),
    microsoft: (body: object = {}) => signInWith('microsoft', body),
  }
}

/** Runs `action` just before the first query with this text. When it throws, the
 * query fails. */
export function beforeQuery(text: string, action: () => Promise<unknown>) {
  const pool = getPool()
  const run = pool.query.bind(pool)
  let done = false
  // A request in it is one of its own. Better Auth would take it for a part of
  // the request that asks this query.
  const act = AsyncResource.bind(action)
  const spy = vi
    .spyOn(pool, 'query')
    .mockImplementation((...args: Parameters<typeof run>) => {
      if (done || !inspect(args[0]).includes(text)) return run(...args)
      done = true
      return act().then(() => run(...args))
    })
  return () => {
    spy.mockRestore()
    expect(done).toBe(true)
  }
}
