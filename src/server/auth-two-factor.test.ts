import { execFileSync } from 'node:child_process'
import { createSign, generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { inspect } from 'node:util'
import { applySetCookies } from 'better-auth/cookies'
import { eq, sql } from 'drizzle-orm'
import { escapeLiteral } from 'pg'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  endOtherSessions,
  isWaitingForCode,
  listSessions,
} from '#/server/auth.ts'
import { getDb, getPool } from '#/server/db/client.ts'
import { switchOrganization } from '#/server/db/organizations.ts'
import {
  auditLog,
  invitation,
  member,
  organization,
  session,
  twoFactor,
  user,
  verification,
} from '#/server/db/schema.ts'
import type { sendEmail } from '#/server/jobs/email.ts'
import {
  beforeQuery,
  cookiesOf,
  idToken,
  startServer,
} from '../../test/auth-server.ts'
import { totp } from '../../test/totp.ts'

const send = vi.hoisted(() => vi.fn<typeof sendEmail>(async () => {}))
vi.mock('#/server/jobs/email.ts', () => ({ sendEmail: send }))

type Server = Awaited<ReturnType<typeof startServer>>

const email = 'ada@example.com'
const password = 'correct horse'
const wrongCode = 'abcdef'
const byGoogle = { sub: '1', name: 'Ada', email, email_verified: true }

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
/** As Google signs it, for a request without its page. */
function signedByGoogle() {
  const encode = (part: object) =>
    Buffer.from(JSON.stringify(part)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const text = `${encode({ alg: 'RS256', kid: 'key' })}.${encode({
    ...byGoogle,
    iss: 'https://accounts.google.com',
    aud: 'id',
    iat: now,
    exp: now + 600,
  })}`
  const signature = createSign('RSA-SHA256').update(text).sign(keys.privateKey)
  return `${text}.${signature.toString('base64url')}`
}

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  await getDb().delete(verification)
  send.mockClear()
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.includes('/certs')) {
      const key = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'key' }
      return Response.json({ keys: [{ ...key, alg: 'RS256', use: 'sig' }] })
    }
    const claims = url.includes('microsoft')
      ? { oid: 'ada', name: 'Ada', email, verified_primary_email: [email] }
      : byGoogle
    return Response.json({ access_token: 'token', id_token: idToken(claims) })
  })
  return () => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

const json = async (response: Response) =>
  (await response.json()) as Record<string, unknown>

const sessions = () => getDb().select().from(session)
const stored = async () => (await getDb().select().from(twoFactor))[0]
const audited = async () =>
  (
    await getDb()
      .select({ type: auditLog.type })
      .from(auditLog)
      .orderBy(auditLog.createdAt)
  ).map(({ type }) => type)

const signIn = ({ request }: Server, more: object = {}) =>
  request('/sign-in/email', { email, password, ...more })

/** Signs up, and joins a company, which has an audit log. */
async function signUp(server: Server, passwordless = false) {
  const cookie = passwordless
    ? (await server.google()).cookie
    : cookiesOf(
        await server.request('/sign-up/email', {
          name: 'Ada',
          email,
          password,
        }),
      )
  const [ada] = await getDb()
    .update(user)
    .set({ emailVerified: true })
    .returning()
  const [org] = await getDb()
    .insert(organization)
    .values({ name: 'Team', slug: 'team' })
    .returning()
  await getDb()
    .insert(member)
    .values({ userId: ada!.id, organizationId: org!.id, role: 'owner' })
  return { cookie, id: ada!.id, orgId: org!.id }
}

async function startSetup({ request }: Server, cookie: string, body: object) {
  const response = await request('/two-factor/enable', body, cookie)
  expect(response.status).toBe(200)
  const { totpURI } = await json(response)
  const uri = new URL(String(totpURI))
  return { uri, key: uri.searchParams.get('secret')! }
}

async function turnOn(server: Server, cookie: string, body: object) {
  const { key } = await startSetup(server, cookie, body)
  const response = await server.request(
    '/two-factor/verify-totp',
    { code: totp(key) },
    cookie,
  )
  expect(response.status).toBe(200)
  const { backupCodes } = await json(response)
  return {
    key,
    backupCodes: backupCodes as string[],
    cookie: cookiesOf(response),
  }
}

/** Someone who has it on, and is signed in. */
async function withTwoFactor(passwordless = false) {
  const server = await startServer({ EMAIL_DRIVER: 'console' })
  const person = await signUp(server, passwordless)
  const body = passwordless ? {} : { password }
  const on = await turnOn(server, person.cookie, body)
  return { ...server, server, ...person, ...on }
}

/** Sends a code to check, and returns the code of the error, if any. */
const sendCode = async (
  { request }: Server,
  cookie: string,
  code: string,
  path = 'totp',
) =>
  (await json(await request(`/two-factor/verify-${path}`, { code }, cookie)))
    .code
const locked = 'ACCOUNT_TEMPORARILY_LOCKED'

const signedIn = async ({ request }: Server, cookie: string) =>
  (await (await request('/get-session', undefined, cookie)).text()) !== 'null'

const sessionId = async ({ request }: Server, cookie: string) => {
  const answer = await json(await request('/get-session', undefined, cookie))
  return (answer as { session: { id: string } }).session.id
}

const hour = 60 * 60
const week = 7 * 24 * hour

/** Whether the session has just been made or extended. */
const lastsAWeek = async ({ auth }: Server, cookie: string) => {
  const found = await auth.api.getSession({
    headers: new Headers({ cookie }),
    query: { disableRefresh: true },
  })
  const left = Number(found?.session.expiresAt) - Date.now()
  return left > (week - 60) * 1000 && left <= week * 1000
}

/** What an answer does to the cookie of the session, if anything. */
const sessionCookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((value) => value.includes('session_token='))

/** As if the time went by since. */
const goBy = (seconds: number) =>
  getDb()
    .update(session)
    .set({
      expiresAt: sql`${session.expiresAt} - make_interval(secs => ${seconds})`,
    })

describe('turning it on', () => {
  it('needs the password and a code from the key, and gives ten codes', async () => {
    const server = await startServer({})
    const { cookie, id } = await signUp(server)
    const { request } = server
    for (const body of [{}, { password: 'wrong horse' }]) {
      const refused = await request('/two-factor/enable', body, cookie)
      expect(await json(refused)).toMatchObject({ code: 'INVALID_PASSWORD' })
    }
    expect(await stored()).toBeUndefined()

    const { uri, key } = await startSetup(server, cookie, { password })
    expect(uri.protocol).toBe('otpauth:')
    expect(decodeURIComponent(uri.pathname)).toBe(`/HirePug:${email}`)
    expect(uri.searchParams.get('issuer')).toBe('HirePug')
    const wrong = await request(
      '/two-factor/verify-totp',
      { code: wrongCode },
      cookie,
    )
    expect(await json(wrong)).toMatchObject({ code: 'INVALID_CODE' })
    expect((await stored())?.failedVerificationCount).toBe(0)
    // Not on yet, so nothing is asked.
    expect(await signedIn(server, cookiesOf(await signIn(server)))).toBe(true)

    const on = await request(
      '/two-factor/verify-totp',
      { code: totp(key) },
      cookie,
    )
    const { backupCodes } = await json(on)
    expect(new Set(backupCodes as string[]).size).toBe(10)
    // The new session takes the place of the old one, which ends soon.
    const now = cookiesOf(on)
    expect(await signedIn(server, now)).toBe(true)
    expect(await signedIn(server, cookie)).toBe(true)
    const list = await listSessions(id, await sessionId(server, now))
    expect(list.map((row) => row.current)).toEqual([true, false])
    await goBy(31)
    expect(await signedIn(server, cookie)).toBe(false)
    expect(await signedIn(server, now)).toBe(true)
    expect(await audited()).toEqual(['signed_in'])
  })

  it('in two tabs at once gives the codes that work', async () => {
    const server = await startServer({})
    const { cookie } = await signUp(server)
    const old = await startSetup(server, cookie, { password })
    const { key, backupCodes } = await turnOn(server, cookie, { password })
    expect(key).not.toBe(old.key)
    const waiting = cookiesOf(await signIn(server))
    const accepted = await server.request(
      '/two-factor/verify-backup-code',
      { code: backupCodes[9] },
      waiting,
    )
    expect(accepted.status).toBe(200)
  })

  it('stays in the current company', async () => {
    const server = await startServer({})
    const { cookie, id, orgId } = await signUp(server)
    const [other] = await getDb()
      .insert(organization)
      .values({ name: 'Other', slug: 'other' })
      .returning()
    await getDb()
      .insert(member)
      .values({ userId: id, organizationId: other!.id, role: 'member' })
    const [here] = await sessions()
    await switchOrganization(id, here!.id, orgId)
    // Another browser switches after that.
    const [there] = await getDb()
      .insert(session)
      .values({
        userId: id,
        token: 'x',
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning()
    await switchOrganization(id, there!.id, other!.id)
    await turnOn(server, cookie, { password })
    const now = (await sessions()).filter(
      (row) => row.id !== there!.id && row.id !== here!.id,
    )
    expect(now).toMatchObject([{ activeOrganizationId: orgId }])
    expect(now[0]!.createdAt).toEqual(here!.createdAt)
  })

  it('tells no codes when a session is only extended', async () => {
    const { server, request, cookie } = await withTwoFactor()
    await goBy(2 * hour)
    const wrong = await request(
      '/two-factor/verify-totp',
      { code: wrongCode },
      cookie,
    )
    expect(await lastsAWeek(server, cookie)).toBe(true)
    expect(await json(wrong)).not.toHaveProperty('backupCodes')
  })

  it('stores nothing that can be read, and never tells it again', async () => {
    const logged = (['log', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    )
    const { request, cookie, key, backupCodes } = await withTwoFactor()
    const working = beforeQuery('update "two_factor"', () =>
      Promise.reject(new Error('no database')),
    )
    const body = { password }
    const failed = await request(
      '/two-factor/generate-backup-codes',
      body,
      cookie,
    )
    expect(failed.status).toBe(500)
    working()
    const log = inspect(
      logged.flatMap((spy) => spy.mock.calls),
      { depth: null },
    )
    for (const spy of logged) spy.mockRestore()
    expect(log).toContain('no database')
    const row = inspect(await stored())
    expect(log).not.toContain((await stored())!.backupCodes)
    for (const secret of [key, ...backupCodes]) {
      expect(log).not.toContain(secret)
      expect(row).not.toContain(secret)
      expect(inspect(await getDb().select().from(auditLog))).not.toContain(
        secret,
      )
    }
    for (const path of [
      'get-totp-uri',
      'view-backup-codes',
      'generate-totp',
      'send-otp',
      'verify-otp',
    ]) {
      const answer = await request(`/two-factor/${path}`, { password }, cookie)
      expect(answer.status).toBe(404)
    }
    const again = await request('/two-factor/enable', { password }, cookie)
    expect(await json(again)).toMatchObject({ code: 'TOTP_ALREADY_ENABLED' })
    const once = await request(
      '/two-factor/verify-totp',
      { code: totp(key) },
      cookie,
    )
    expect(await json(once)).not.toHaveProperty('backupCodes')
  })
})

describe('signing in', () => {
  /** Each ends with the cookies of a sign-in that waits for its code. */
  const ways = {
    password: async (server: Server) => {
      const response = await signIn(server, { callbackURL: '/invite/1' })
      const body = await json(response)
      expect(body).toMatchObject({ twoFactorRedirect: true })
      expect(body).not.toHaveProperty('token')
      return cookiesOf(response)
    },
    Google: async (server: Server) => {
      const { location, cookie } = await server.google({
        callbackURL: '/invite/1',
      })
      expect(location).toBe('/two-factor?redirect=%2Finvite%2F1')
      return cookie
    },
    Microsoft: async (server: Server) => {
      const { location, cookie } = await server.microsoft({
        callbackURL: '/invite/1',
      })
      expect(location).toBe('/two-factor?redirect=%2Finvite%2F1')
      return cookie
    },
    'the link in an email': async () => {
      // As for someone whose account is older than the mail server.
      await getDb().update(user).set({ emailVerified: false })
      const withMail = await startServer({ EMAIL_DRIVER: 'smtp' })
      await signIn(withMail, { callbackURL: '/invite/1' })
      const { text } = send.mock.lastCall![0]
      const link = /\/api\/auth(\S+)/.exec(text)![1]!
      const response = await withMail.request(link)
      expect(response.status).toBe(302)
      expect(response.headers.get('location')).toBe(
        '/two-factor?redirect=%2Finvite%2F1',
      )
      return cookiesOf(response)
    },
    'an ID token of Google': async (server: Server) => {
      const response = await server.request('/sign-in/social', {
        provider: 'google',
        idToken: { token: signedByGoogle() },
      })
      const body = await json(response)
      expect(body).toMatchObject({ twoFactorRedirect: true })
      expect(body).not.toHaveProperty('token')
      return cookiesOf(response)
    },
  }

  it.each(Object.entries(ways))(
    'with %s gives a session only after the code',
    async (_, start) => {
      const { server, request, key } = await withTwoFactor()
      await getDb().delete(session)
      await getDb().delete(auditLog)

      const waiting = await start(server)
      expect(await sessions()).toEqual([])
      expect(await audited()).toEqual([])
      expect(await signedIn(server, waiting)).toBe(false)
      expect(await isWaitingForCode(new Headers({ cookie: waiting }))).toBe(
        true,
      )

      const wrong = await request(
        '/two-factor/verify-totp',
        { code: wrongCode },
        waiting,
      )
      expect(await json(wrong)).toMatchObject({ code: 'INVALID_CODE' })
      expect(await sessions()).toEqual([])
      expect(await audited()).toEqual(['sign_in_failed'])

      const right = await request(
        '/two-factor/verify-totp',
        { code: totp(key) },
        waiting,
      )
      expect(right.status).toBe(200)
      expect(await signedIn(server, cookiesOf(right))).toBe(true)
      expect(await sessions()).toHaveLength(1)
      expect(await audited()).toEqual(['sign_in_failed', 'signed_in'])

      // The sign-in is over.
      const again = await request(
        '/two-factor/verify-totp',
        { code: totp(key) },
        waiting,
      )
      expect(await json(again)).toMatchObject({
        code: 'INVALID_TWO_FACTOR_COOKIE',
      })
    },
  )

  it('sends no cookie of a session before the code', async () => {
    const { google, server } = await withTwoFactor()
    const answers = [
      cookiesOf(await signIn(server)),
      (await google()).cookie,
      cookiesOf(
        await server.request('/sign-in/social', {
          provider: 'google',
          idToken: { token: signedByGoogle() },
        }),
      ),
    ]
    for (const cookies of answers) {
      expect(cookies).not.toMatch(/session_token=[^;]/)
    }
  })

  it('without two-factor is as before', async () => {
    const server = await startServer({})
    const { cookie } = await signUp(server)
    expect(await isWaitingForCode(new Headers({ cookie }))).toBe(false)
    const byPassword = await signIn(server, { callbackURL: '/invite/1' })
    expect(await json(byPassword)).toMatchObject({
      redirect: true,
      url: '/invite/1',
      token: expect.any(String),
    })
    for (const way of [server.google, server.microsoft]) {
      const answer = await way()
      expect(answer.location).toBe('/dashboard')
      expect(await signedIn(server, answer.cookie)).toBe(true)
    }
    expect(await audited()).toEqual(
      Array.from({ length: 3 }, () => 'signed_in'),
    )
  })

  it('still asks for the code once a session was extended', async () => {
    const { server, cookie } = await withTwoFactor()
    // To Better Auth, that is a new session.
    await goBy(2 * hour)
    expect(await signedIn(server, cookie)).toBe(true)
    expect(await lastsAWeek(server, cookie)).toBe(true)
  })

  it('accepts a backup code once, and no old one', async () => {
    const { server, request, cookie, backupCodes } = await withTwoFactor()
    const use = async (code: string) => {
      const waiting = cookiesOf(await signIn(server))
      return request('/two-factor/verify-backup-code', { code }, waiting)
    }
    expect((await use(backupCodes[0]!)).status).toBe(200)
    expect(await json(await use(backupCodes[0]!))).toMatchObject({
      code: 'INVALID_BACKUP_CODE',
    })

    const refused = await request(
      '/two-factor/generate-backup-codes',
      { password: 'wrong horse' },
      cookie,
    )
    expect(await json(refused)).toMatchObject({ code: 'INVALID_PASSWORD' })
    const fresh = await json(
      await request('/two-factor/generate-backup-codes', { password }, cookie),
    )
    expect((await use(backupCodes[1]!)).status).toBe(401)
    expect((await use((fresh.backupCodes as string[])[0]!)).status).toBe(200)
  })

  it('cannot remember a device', async () => {
    const { server, request, key } = await withTwoFactor()
    const right = await request(
      '/two-factor/verify-totp',
      { code: totp(key), trustDevice: true },
      cookiesOf(await signIn(server)),
    )
    expect(right.status).toBe(200)
    const again = await server.request(
      '/sign-in/email',
      { email, password },
      cookiesOf(right),
    )
    expect(await json(again)).toMatchObject({ twoFactorRedirect: true })
  })

  it('asks for the code after a password reset too', async () => {
    const { server, request, key } = await withTwoFactor()
    const waiting = [await ways.password(server), await ways.Google(server)]
    await request('/request-password-reset', { email, redirectTo: '/reset' })
    const { text } = send.mock.lastCall![0]
    const token = /reset-password\/([^?]+)/.exec(text)![1]!
    const newPassword = 'another horse'
    const reset = await request('/reset-password', { token, newPassword })
    expect(reset.status).toBe(200)
    for (const cookie of waiting) {
      expect(await sendCode(server, cookie, totp(key))).toBe(
        'INVALID_TWO_FACTOR_COOKIE',
      )
    }
    expect(await sessions()).toEqual([])
    expect((await stored())?.failedVerificationCount).toBe(0)

    const response = await signIn(server, { password: newPassword })
    expect(await json(response.clone())).toMatchObject({
      twoFactorRedirect: true,
    })
    const again = cookiesOf(response)
    expect(await sendCode(server, again, totp(key))).toBeUndefined()
    expect(await sessions()).toHaveLength(1)
  })

  it('ends after 5 wrong codes, and after 10 in a row waits 15 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { server, key, backupCodes } = await withTwoFactor()
    const start = async () => cookiesOf(await signIn(server))
    const attempt = (cookie: string, code: string, path?: string) =>
      sendCode(server, cookie, code, path)
    const tooMany = 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE'

    const first = await start()
    for (const path of ['totp', 'totp', 'totp']) {
      expect(await attempt(first, wrongCode, path)).toBe('INVALID_CODE')
    }
    expect(await attempt(first, 'x', 'backup-code')).toBe('INVALID_BACKUP_CODE')
    expect(await attempt(first, wrongCode)).toBe(tooMany)
    // Also with a right code.
    expect(await attempt(first, totp(key))).toBe(tooMany)
    // From before and after turning it on.
    expect(await sessions()).toHaveLength(2)

    const second = await start()
    for (let wrong = 6; wrong < 10; wrong++) {
      expect(await attempt(second, wrongCode)).toBe('INVALID_CODE')
    }
    expect(await attempt(second, wrongCode)).toBe(tooMany)
    expect(await attempt(await start(), totp(key))).toBe(locked)
    expect(await attempt(await start(), backupCodes[0]!, 'backup-code')).toBe(
      locked,
    )

    vi.setSystemTime(Date.now() + 14 * 60 * 1000)
    expect(await attempt(await start(), totp(key))).toBe(locked)
    vi.setSystemTime(Date.now() + 61 * 1000)
    expect(await attempt(await start(), totp(key))).toBeUndefined()
    expect(await sessions()).toHaveLength(3)
  })

  it('checks 10 wrong codes at most when more come at once', async () => {
    const { server } = await withTwoFactor()
    const waiting: string[] = []
    for (let i = 0; i < 14; i++) waiting.push(cookiesOf(await signIn(server)))
    const answers = await Promise.all(
      waiting.map((cookie) => sendCode(server, cookie, wrongCode)),
    )
    expect(answers.sort()).toEqual([
      ...Array.from({ length: 4 }, () => locked),
      ...Array.from({ length: 10 }, () => 'INVALID_CODE'),
    ])
  })

  it('counts a wrong code once, and a right one starts again', async () => {
    const { server, cookie, key, backupCodes } = await withTwoFactor()
    const count = async () => (await stored())?.failedVerificationCount
    const waiting = cookiesOf(await signIn(server))
    await sendCode(server, waiting, wrongCode)
    expect(await count()).toBe(1)
    await sendCode(server, cookie, 'x', 'backup-code')
    expect(await count()).toBe(2)
    expect(await sendCode(server, waiting, totp(key))).toBeUndefined()
    expect(await count()).toBe(0)

    await sendCode(server, cookie, wrongCode)
    expect(await count()).toBe(1)
    // Nothing is checked for a sign-in that has ended.
    expect(await sendCode(server, waiting, wrongCode)).toBe(
      'INVALID_TWO_FACTOR_COOKIE',
    )
    expect(await count()).toBe(1)
    const right = backupCodes[0]!
    expect(await sendCode(server, cookie, right, 'backup-code')).toBeUndefined()
    expect(await count()).toBe(0)
  })

  it.each([
    ['a password', false],
    ['no password', true],
  ])(
    'also limits who has a session already, with %s',
    async (_, passwordless) => {
      const { server, request, cookie, key, backupCodes } =
        await withTwoFactor(passwordless)
      for (let i = 0; i < 5; i++) {
        expect(await sendCode(server, cookie, wrongCode)).toBe('INVALID_CODE')
        expect(await sendCode(server, cookie, 'x', 'backup-code')).toBe(
          'INVALID_BACKUP_CODE',
        )
      }
      const { cookie: waiting } = await server.google()
      for (const sender of [cookie, waiting]) {
        expect(await sendCode(server, sender, totp(key))).toBe(locked)
        expect(
          await sendCode(server, sender, backupCodes[0]!, 'backup-code'),
        ).toBe(locked)
      }
      if (passwordless) {
        const body = { password: totp(key) }
        const off = await request('/two-factor/disable', body, cookie)
        expect(await json(off)).toMatchObject({ code: locked })
      }
      expect(await stored()).toBeDefined()
    },
  )
})

/** Each is ready to be done with the cookies that it gives. */
const starts = {
  on: async () => {
    const server = await startServer({})
    const person = await signUp(server)
    const { key } = await startSetup(server, person.cookie, { password })
    const submit = (cookie: string) =>
      server.request('/two-factor/verify-totp', { code: totp(key) }, cookie)
    return { server, ...person, submit }
  },
  off: async () => {
    const { server, id, orgId, cookie } = await withTwoFactor()
    // The one from before turning it on.
    await goBy(31)
    const submit = (now: string) =>
      server.request('/two-factor/disable', { password }, now)
    return { server, id, orgId, cookie, submit }
  },
}

/** Ends with the cookies from before the change, and those of its answer. */
async function change(start: (typeof starts)[keyof typeof starts]) {
  const { submit, cookie: old, ...rest } = await start()
  const answer = await submit(old)
  expect(answer.status).toBe(200)
  return { ...rest, old, now: cookiesOf(answer) }
}

async function joinOther(userId: string) {
  const [other] = await getDb()
    .insert(organization)
    .values({ name: 'Other', slug: 'other' })
    .returning()
  await getDb()
    .insert(member)
    .values({ userId, organizationId: other!.id, role: 'member' })
  return other!.id
}

const companyOf = async ({ request }: Server, cookie: string) => {
  const answer = await json(await request('/get-session', undefined, cookie))
  return (answer as { session: { activeOrganizationId: string } }).session
    .activeOrganizationId
}

/** The switch of the menu, and that of an address of another company. */
const switches = {
  'the menu': async (server: Server, cookie: string, _: string, to: string) => {
    const answer = await server.request(
      '/organization/set-active',
      { organizationId: to },
      cookie,
    )
    expect(answer.status).toBe(200)
    return answer
  },
  'an address': async (
    server: Server,
    cookie: string,
    userId: string,
    to: string,
  ) => switchOrganization(userId, await sessionId(server, cookie), to),
}

describe.each(Object.entries(starts))(
  'the session from before turning it %s',
  (_, start) => {
    it('works for 30 seconds, however often it is used', async () => {
      const { server, orgId, old, now } = await change(start)
      const { request } = server
      const use = async () => {
        const answers = [
          await request('/get-session', undefined, old),
          await request(
            '/organization/set-active',
            { organizationId: orgId },
            old,
          ),
          await request('/two-factor/verify-totp', { code: wrongCode }, old),
        ]
        for (const answer of answers) {
          // Or it takes the place of the new one in the browser.
          expect(cookiesOf(answer)).not.toContain('session_token')
        }
        expect(answers[0]!.status).toBe(200)
        expect(answers[1]!.status).toBe(200)
      }
      await use()
      expect(await signedIn(server, now)).toBe(true)
      await goBy(25)
      await use()
      expect(await signedIn(server, old)).toBe(true)
      await goBy(6)
      expect(await signedIn(server, old)).toBe(false)
      expect(await signedIn(server, now)).toBe(true)
    })

    it('is in no list, and ends with the others', async () => {
      const { server, id, old, now } = await change(start)
      const current = await sessionId(server, now)
      // Also while the browser does not have the new one yet.
      for (const cookie of [now, old]) {
        const list = await listSessions(id, await sessionId(server, cookie))
        expect(list).toMatchObject([{ id: current, current: true }])
      }
      await endOtherSessions(id, await sessionId(server, old))
      expect(await signedIn(server, now)).toBe(true)
      expect(await signedIn(server, old)).toBe(true)
      await endOtherSessions(id, current)
      expect(await signedIn(server, now)).toBe(true)
      expect(await signedIn(server, old)).toBe(false)
    })

    it('ends no later when it is replaced again', async () => {
      const { server, old } = await change(start)
      await goBy(25)
      if (await stored()) {
        await server.request('/two-factor/disable', { password }, old)
      } else {
        await turnOn(server, old, { password })
      }
      expect(await signedIn(server, old)).toBe(true)
      await goBy(6)
      expect(await signedIn(server, old)).toBe(false)
    })

    it.each(Object.entries(switches))(
      'still switches company for both, by %s',
      async (__, switchTo) => {
        const { server, id, orgId, old, now } = await change(start)
        const other = await joinOther(id)
        const [elsewhere] = await getDb()
          .insert(session)
          .values({
            userId: id,
            token: 'x',
            activeOrganizationId: orgId,
            expiresAt: new Date(Date.now() + 60_000),
          })
          .returning()
        await switchTo(server, old, id, other)
        expect(await companyOf(server, now)).toBe(other)
        expect(await sessions()).toContainEqual(elsewhere)
        // The later choice.
        await switchTo(server, now, id, orgId)
        expect(await companyOf(server, now)).toBe(orgId)
      },
    )

    it.each(Object.entries(switches))(
      'keeps a switch that comes while it is replaced, by %s',
      async (__, switchTo) => {
        const { server, id, orgId, cookie, submit } = await start()
        await switchTo(server, cookie, id, orgId)
        const other = await joinOther(id)
        const done = beforeQuery('insert into "session"', async () =>
          switchTo(server, cookie, id, other),
        )
        const answer = await submit(cookie)
        done()
        expect(await companyOf(server, cookiesOf(answer))).toBe(other)
      },
    )

    it.each(['/get-session', '/organization/set-active'])(
      'ends, also when %s read it before and extends it after',
      async (path) => {
        const { server, orgId, cookie, submit } = await start()
        await goBy(2 * hour)
        let now = ''
        const done = beforeQuery('update "session"', async () => {
          now = cookiesOf(await submit(cookie))
        })
        const body = path.includes('set-active')
          ? { organizationId: orgId }
          : undefined
        const late = await server.request(path, body, cookie)
        done()
        expect(late.status).toBe(200)
        expect(await late.text()).not.toBe('null')
        expect(cookiesOf(late)).not.toContain('session_token')
        await goBy(31)
        expect(await signedIn(server, cookie)).toBe(false)
        expect(await signedIn(server, now)).toBe(true)
      },
    )

    it.each(['/get-session', '/organization/set-active'])(
      'does not come back when an earlier answer of %s arrives last',
      async (path) => {
        const { server, orgId, cookie, submit } = await start()
        await goBy(2 * hour)
        const early = await server.request(
          path,
          path.includes('set-active') ? { organizationId: orgId } : undefined,
          cookie,
        )
        expect(early.status).toBe(200)
        expect(await lastsAWeek(server, cookie)).toBe(true)
        const changed = await submit(cookie)
        expect(changed.status).toBe(200)

        const browser = new Headers({ cookie })
        applySetCookies(browser, changed.headers.getSetCookie())
        applySetCookies(browser, early.headers.getSetCookie())
        await goBy(31)
        expect(await signedIn(server, browser.get('cookie')!)).toBe(true)
        expect(await signedIn(server, cookie)).toBe(false)
      },
    )

    it('gives way to one whose cookie the browser keeps for 400 days', async () => {
      const { cookie, submit } = await start()
      expect(sessionCookieOf(await submit(cookie))).toMatch(keptFor400Days)
    })
  },
)

const keptFor400Days = /session_token=[^;]+; Max-Age=34560000;/

describe('the cookie of a session', () => {
  it('is kept for 400 days after signing in', async () => {
    const server = await startServer({})
    await signUp(server)
    expect(sessionCookieOf(await signIn(server))).toMatch(keptFor400Days)
    const { headers } = (await server.google()).answer
    expect(sessionCookieOf(new Response(null, { headers }))).toMatch(
      keptFor400Days,
    )
  })

  it('is not set again when the session is extended', async () => {
    const server = await startServer({})
    const { cookie } = await signUp(server)
    await goBy(2 * hour)
    expect(await lastsAWeek(server, cookie)).toBe(false)
    const answer = await server.request('/get-session', undefined, cookie)
    expect(await answer.text()).not.toBe('null')
    expect(await lastsAWeek(server, cookie)).toBe(true)
    expect(sessionCookieOf(answer)).toBeUndefined()

    // As a server function asks for it.
    await goBy(2 * hour)
    const { headers } = await server.auth.api.getSession({
      headers: new Headers({ cookie }),
      returnHeaders: true,
    })
    expect(await lastsAWeek(server, cookie)).toBe(true)
    expect(headers.getSetCookie()).toEqual([])
  })

  it('does not let in who was away for 7 days', async () => {
    const server = await startServer({})
    const { cookie } = await signUp(server)
    await goBy(week - hour)
    expect(await signedIn(server, cookie)).toBe(true)
    await goBy(week + 1)
    const answer = await server.request('/get-session', undefined, cookie)
    expect(await answer.text()).toBe('null')
    expect(sessionCookieOf(answer)).toMatch(/session_token=; Max-Age=0;/)
  })

  it('is removed by signing out', async () => {
    const server = await startServer({})
    const { cookie } = await signUp(server)
    const answer = await server.request('/sign-out', {}, cookie)
    expect(answer.status).toBe(200)
    expect(sessionCookieOf(answer)).toMatch(/session_token=; Max-Age=0;/)
    expect(await signedIn(server, cookie)).toBe(false)
  })
})

describe('changing it twice from one browser', () => {
  /** One session, and the browser has its cookie after every answer. */
  async function expectOne(
    server: Server,
    id: string,
    answers: Response[],
    sent = '',
  ) {
    await goBy(31)
    for (const answer of answers) {
      expect(answer.status).toBe(200)
      const cookie = sessionCookieOf(answer) ? cookiesOf(answer) : sent
      expect(await signedIn(server, cookie)).toBe(true)
      const list = await listSessions(id, await sessionId(server, cookie))
      expect(list).toMatchObject([{ current: true }])
    }
  }

  it('with the cookie from before leaves one session', async () => {
    const { server, id, cookie, submit } = await starts.on()
    const on = await submit(cookie)
    const off = await server.request(
      '/two-factor/disable',
      { password },
      cookie,
    )
    await expectOne(server, id, [on, off])
  })

  it('with the new cookie leaves one session too', async () => {
    const { server, id, cookie, submit } = await starts.on()
    const on = await submit(cookie)
    const off = await server.request(
      '/two-factor/disable',
      { password },
      cookiesOf(on),
    )
    // It is the one that was sent, so the answer does not set it.
    expect(sessionCookieOf(off)).toBeUndefined()
    await expectOne(server, id, [on, off], cookiesOf(on))
  })

  it('at once leaves one session', async () => {
    const { server, id, cookie, submit } = await starts.off()
    let second: Response | undefined
    // Both have seen that it is on.
    const query = 'update "user" set "two_factor_enabled"'
    const done = beforeQuery(query, async () => {
      second = await submit(cookie)
    })
    const first = await submit(cookie)
    done()
    await expectOne(server, id, [first, second!])
  })
})

describe('turning it off', () => {
  it('needs the password, and then deletes the key', async () => {
    const { server, request, cookie, key } = await withTwoFactor()
    for (const body of [{}, { password: totp(key) }]) {
      const refused = await request('/two-factor/disable', body, cookie)
      expect(await json(refused)).toMatchObject({ code: 'INVALID_PASSWORD' })
    }
    expect(await stored()).toBeDefined()

    const off = await request('/two-factor/disable', { password }, cookie)
    expect(off.status).toBe(200)
    expect(await stored()).toBeUndefined()
    // Turned on just before, so the session is still the same.
    expect(await signedIn(server, cookie)).toBe(true)
    expect(await audited()).toEqual([])
    const again = await request('/two-factor/disable', { password }, cookie)
    expect(await json(again)).toMatchObject({ code: 'TWO_FACTOR_NOT_ENABLED' })
    expect(await signedIn(server, cookiesOf(await signIn(server)))).toBe(true)

    // On again, with a new key.
    const next = await turnOn(server, cookie, { password })
    expect(next.key).not.toBe(key)
    const refused = await request(
      '/two-factor/verify-totp',
      { code: totp(key) },
      cookiesOf(await signIn(server)),
    )
    expect(refused.status).toBe(401)
  })

  it('needs a code from someone without a password', async () => {
    const { server, request, cookie, key, backupCodes } =
      await withTwoFactor(true)
    const ask = async (path: string, code?: string) =>
      request(`/two-factor/${path}`, { password: code }, cookie)
    for (const path of ['disable', 'generate-backup-codes']) {
      for (const code of [undefined, '', wrongCode]) {
        expect((await ask(path, code)).status).toBe(401)
      }
    }
    expect((await stored())?.failedVerificationCount).toBe(6)

    const fresh = await ask('generate-backup-codes', ` ${backupCodes[0]} `)
    const codes = (await json(fresh)).backupCodes as string[]
    expect(codes).toHaveLength(10)
    expect((await stored())?.failedVerificationCount).toBe(0)
    expect((await ask('disable', backupCodes[1])).status).toBe(401)
    // As the app shows it.
    const code = totp(key).replace(/^.../, '$& ')
    const off = await ask('disable', code)
    expect(off.status).toBe(200)
    expect(await stored()).toBeUndefined()
    expect(await signedIn(server, cookie)).toBe(true)
    expect((await server.google()).location).toBe('/dashboard')
  })

  it('without a password also waits after 10 wrong codes', async () => {
    const { request, cookie, key } = await withTwoFactor(true)
    const turnOff = async (code: string) =>
      (
        await json(
          await request('/two-factor/disable', { password: code }, cookie),
        )
      ).code
    const wrong = await Promise.all(
      Array.from({ length: 12 }, () => turnOff(wrongCode)),
    )
    expect(wrong.filter((code) => code === locked)).toHaveLength(2)
    expect(await turnOff(totp(key))).toBe(locked)

    await getDb().update(twoFactor).set({ lockedUntil: new Date() })
    expect(await turnOff(wrongCode)).toBe('INVALID_BACKUP_CODE')
    expect(await stored()).toMatchObject({
      failedVerificationCount: 1,
      lockedUntil: null,
    })
    expect(await turnOff(totp(key))).toBeUndefined()
  })
})

it('can be turned off in the database, as docs/configuration.md says', async () => {
  const { server, id } = await withTwoFactor()
  const irish = "o'brien@example.com"
  await getDb().update(user).set({ email: irish })
  const docs = readFileSync('docs/configuration.md', 'utf8')
  const [, command, commands] = /^(docker .+) <<'SQL'\n([\s\S]+?)\nSQL\n/m.exec(
    docs,
  )!
  const typed = command!.replace('person@example.com', "O'Brien@example.com")
  const sent = execFileSync('bash', [
    '-c',
    `docker() { printf '%s\\n' "$@"; }\n${typed}`,
  ]).toString()
  const given = /^email=(.+)$/m.exec(sent)![1]!
  // As psql does it.
  await getPool().query(commands!.replaceAll(":'email'", escapeLiteral(given)))
  expect(await stored()).toBeUndefined()
  expect(await sessions()).toEqual([])
  const cookie = cookiesOf(await signIn(server, { email: irish }))
  expect(await signedIn(server, cookie)).toBe(true)
  expect(await sessions()).toMatchObject([{ userId: id }])
})

it('changes only the person who is signed in', async () => {
  const { server, request, id } = await withTwoFactor()
  const eve = await request('/sign-up/email', {
    name: 'Eve',
    email: 'eve@example.com',
    password,
  })
  const cookie = cookiesOf(eve)
  const about = { password, userId: id, email }
  for (const [path, body] of [
    ['disable', about],
    ['generate-backup-codes', about],
  ] as const) {
    const refused = await request(`/two-factor/${path}`, body, cookie)
    expect(await json(refused)).toMatchObject({
      code: 'TWO_FACTOR_NOT_ENABLED',
    })
    expect((await request(`/two-factor/${path}`, body)).status).toBe(401)
  }
  await request('/two-factor/enable', about, cookie)
  const rows = await getDb()
    .select()
    .from(twoFactor)
    .where(eq(twoFactor.userId, id))
  expect(rows).toMatchObject([{ verified: true }])
  expect(await json(await signIn(server))).toMatchObject({
    twoFactorRedirect: true,
  })
})

describe('an organization that requires it', () => {
  const weekAgo = () => new Date(Date.now() - week * 1000)

  /** Ada owns two companies. The first one requires it since a week. */
  async function blocked() {
    const server = await startServer({ EMAIL_DRIVER: 'console' })
    const person = await signUp(server)
    const [other] = await getDb()
      .insert(organization)
      .values({ name: 'Other', slug: 'other' })
      .returning()
    await getDb()
      .insert(member)
      .values({ userId: person.id, organizationId: other!.id, role: 'owner' })
    await getDb().update(member).set({ createdAt: weekAgo() })
    await getDb()
      .update(organization)
      .set({ twoFactorRequiredSince: weekAgo() })
      .where(eq(organization.id, person.orgId))
    const invite = async (organizationId: string) => {
      const [row] = await getDb()
        .insert(invitation)
        .values({
          organizationId,
          email: 'secret@example.com',
          role: 'member',
          status: 'pending',
          expiresAt: new Date(Date.now() + week * 1000),
          inviterId: person.id,
        })
        .returning()
      return row!.id
    }
    return { server, ...person, otherId: other!.id, invite }
  }

  it('is closed to who has not set it up, at all addresses of Better Auth', async () => {
    const { server, cookie, orgId, otherId, id, invite } = await blocked()
    const invitationId = await invite(orgId)
    const [own] = await getDb()
      .select()
      .from(member)
      .where(eq(member.organizationId, orgId))
    const before = await getDb().select().from(organization)

    /** Every address that reads or changes an organization. */
    const attempts = (name: string, body: object): [string, object?][] => [
      [`/organization/get-full-organization${name}`],
      [`/organization/get-organization${name}`],
      [`/organization/list-members${name}`],
      [`/organization/list-invitations${name}`],
      [`/organization/get-active-member-role${name}`],
      ['/organization/list'],
      ['/organization/update', { ...body, data: { name: 'Taken' } }],
      [
        '/organization/invite-member',
        { ...body, email: 'eve@example.com', role: 'owner' },
      ],
      [
        '/organization/update-member-role',
        { ...body, memberId: own!.id, role: 'owner' },
      ],
      ['/organization/remove-member', { ...body, memberIdOrEmail: id }],
      [
        '/organization/has-permission',
        { ...body, permissions: { organization: ['update'] } },
      ],
      ['/organization/cancel-invitation', { invitationId }],
    ]
    async function expectRefused(all: [string, object?][]) {
      for (const [path, body] of all) {
        const response = await server.request(path, body, cookie)
        expect([path, response.status, await json(response)]).toEqual([
          path,
          403,
          {
            message:
              'Team requires two-factor sign-in. Reload this page to set it up. Nothing was changed.',
          },
        ])
      }
    }
    const go = (organizationId: string) =>
      server.request('/organization/set-active', { organizationId }, cookie)

    // Switching works, and its answer says nothing of the team.
    const switched = await go(orgId)
    expect([switched.status, await switched.text()]).toEqual([200, '{}'])
    await expectRefused([
      ...attempts('', {}),
      ['/organization/get-active-member'],
    ])

    // From the other company, by naming this one in any way.
    expect((await go(otherId)).status).toBe(200)
    await expectRefused([
      ...attempts(`?organizationId=${orgId}`, { organizationId: orgId }),
      ...attempts(`?organizationId={${orgId}}`, {
        organizationId: orgId.toUpperCase(),
      }),
      ['/organization/get-full-organization?organizationSlug=team'],
      ['/organization/list-members?organizationSlug=team'],
    ])
    expect(await getDb().select().from(organization)).toEqual(before)
    expect(await getDb().$count(invitation)).toBe(1)

    // The other company itself works.
    for (const [path, body] of [
      ['/organization/list-members'],
      [`/organization/list-invitations?organizationId=${otherId}`],
      [
        '/organization/cancel-invitation',
        { invitationId: await invite(otherId) },
      ],
      [
        '/organization/update',
        { organizationId: otherId, data: { name: 'Mine' } },
      ],
    ] satisfies [string, object?][]) {
      expect((await server.request(path, body, cookie)).status).toBe(200)
    }

    // As does everything, once it is on.
    const { cookie: now } = await turnOn(server, cookie, { password })
    const members = `/organization/list-members?organizationId=${orgId}`
    expect((await server.request(members, undefined, now)).status).toBe(200)
  })

  it('tells who joins with an invitation, unless they have it', async () => {
    const { server, orgId, cookie } = await blocked()
    async function join(address: string, hasIt: boolean) {
      const body = { name: 'Bo', email: address, password }
      const own = cookiesOf(await server.request('/sign-up/email', body))
      await getDb()
        .update(user)
        .set({ twoFactorEnabled: hasIt })
        .where(eq(user.email, address))
      await getDb()
        .update(user)
        .set({ twoFactorEnabled: true })
        .where(eq(user.email, email))
      const invited = await server.request(
        '/organization/invite-member',
        { organizationId: orgId, email: address, role: 'member' },
        cookie,
      )
      const { id } = await json(invited)
      send.mockClear()
      const accepted = await server.request(
        '/organization/accept-invitation',
        { invitationId: id },
        own,
      )
      expect(accepted.status).toBe(200)
      return send.mock.calls.map(([{ to, subject }]) => [to, subject])
    }
    expect(await join('bo@example.com', false)).toEqual([
      ['bo@example.com', 'Team requires two-factor sign-in'],
    ])
    expect(await join('cy@example.com', true)).toEqual([])
  })
})
