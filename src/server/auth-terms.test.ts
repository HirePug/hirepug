import { randomInt } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '#/server/db/client.ts'
import { listMembers } from '#/server/db/organizations.ts'
import { invitation, organization, user } from '#/server/db/schema.ts'
import type { Env } from '#/server/env.ts'
import type { sendEmail } from '#/server/jobs/email.ts'

vi.mock('#/server/jobs/email.ts', () => ({
  sendEmail: vi.fn<typeof sendEmail>(async () => {}),
}))

const appUrl = 'http://localhost:3000'
const refusal = 'Agree to the Terms of Service to create an account.'
const email = 'ada@example.com'
const signUpBody = { name: 'Ada', email, password: 'correct horse' }
const agreedOnGoogle = {
  requestSignUp: true,
  additionalData: { agreeToTerms: true },
}

/** A fresh server, because Better Auth reads its settings once. */
async function startServer(settings: Partial<Env>) {
  vi.resetModules()
  const { getEnv } = await import('#/server/env.ts')
  Object.assign(getEnv(), {
    GOOGLE_CLIENT_ID: 'id',
    GOOGLE_CLIENT_SECRET: 'secret',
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

  /** Goes to Google and back, and returns where the browser ends up. */
  async function google(body: object = {}) {
    const start = await request('/sign-in/social', {
      provider: 'google',
      callbackURL: '/dashboard',
      errorCallbackURL: '/sign-in?redirect=%2Finvite%2F1',
      ...body,
    })
    expect(start.status).toBe(200)
    const { url } = (await start.json()) as { url: string }
    const state = new URL(url).searchParams.get('state')
    const back = await request(
      `/callback/google?code=code&state=${state}`,
      undefined,
      cookiesOf(start),
    )
    return { location: back.headers.get('location'), cookie: cookiesOf(back) }
  }

  return { auth, request, google }
}

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')

const records = () =>
  getDb()
    .select({
      email: user.email,
      at: user.termsAcceptedAt,
      version: user.termsVersion,
    })
    .from(user)
    .orderBy(user.email)

const agreed = { email, at: expect.any(Date), version: '2026-12-26' }
const noRecord = { email, at: null, version: null }

const cloud = { BILLING_ENABLED: true }

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  // Google's answer, for the person with the address above.
  const encode = (part: object) =>
    Buffer.from(JSON.stringify(part)).toString('base64url')
  const idToken = `${encode({ alg: 'RS256' })}.${encode({ sub: '1', name: 'Ada', email, email_verified: true })}.x`
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input)
    expect(url).toBe('https://oauth2.googleapis.com/token')
    return Response.json({ access_token: 'token', id_token: idToken })
  })
  return () => vi.unstubAllGlobals()
})

describe('on HirePug Cloud', () => {
  it.each([
    ['without email verification', 'console'],
    ['with email verification', 'smtp'],
  ] as const)(
    'a password sign-up records the agreement, %s',
    async (_, driver) => {
      const { request } = await startServer({ ...cloud, EMAIL_DRIVER: driver })
      const before = Date.now()
      const response = await request('/sign-up/email', {
        ...signUpBody,
        agreeToTerms: true,
        // Only the server decides these.
        termsAcceptedAt: '2001-01-01T00:00:00.000Z',
        termsVersion: '2001-01-01',
      })
      expect(response.status).toBe(200)
      expect(await response.text()).not.toContain('terms')
      const [row] = await records()
      expect(row).toEqual(agreed)
      expect(row!.at!.getTime()).toBeGreaterThanOrEqual(before)
    },
  )

  it.each([
    ['console', undefined],
    ['console', false],
    ['smtp', undefined],
  ] as const)(
    'refuses a password sign-up without agreement (%s, %s)',
    async (driver, agreeToTerms) => {
      const { request } = await startServer({ ...cloud, EMAIL_DRIVER: driver })
      const response = await request('/sign-up/email', {
        ...signUpBody,
        agreeToTerms,
      })
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ message: refusal })
      expect(await records()).toEqual([])
    },
  )

  it('Google sign-up records the agreement', async () => {
    const { google } = await startServer(cloud)
    expect((await google(agreedOnGoogle)).location).toBe('/dashboard')
    expect(await records()).toEqual([agreed])
  })

  it('refuses a Google sign-up without agreement', async () => {
    const { request } = await startServer(cloud)
    const response = await request('/sign-in/social', {
      provider: 'google',
      requestSignUp: true,
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ message: refusal })
  })

  it.each([
    {},
    { additionalData: { requestSignUp: true, agreeToTerms: true } },
  ])('signing in with Google creates no account: %j', async (body) => {
    const { google } = await startServer(cloud)
    expect((await google(body)).location).toBe(
      '/sign-in?redirect=%2Finvite%2F1&error=signup_disabled',
    )
    expect(await records()).toEqual([])
  })

  it('an existing account signs in with Google, and gets no record', async () => {
    const { google } = await startServer(cloud)
    await getDb()
      .insert(user)
      .values({ name: 'Ada', email, emailVerified: true })
    for (const body of [{}, agreedOnGoogle]) {
      const { location, cookie } = await google(body)
      expect(location).toBe('/dashboard')
      expect(cookie).toContain('session_token')
    }
    expect(await records()).toEqual([noRecord])
  })

  it('signing in or signing up again does not change the record', async () => {
    const { request, google } = await startServer(cloud)
    const body = { ...signUpBody, agreeToTerms: true }
    await request('/sign-up/email', body)
    const old = { termsAcceptedAt: new Date(0), termsVersion: 'old' }
    await getDb()
      .update(user)
      .set({ ...old, emailVerified: true })

    expect((await request('/sign-up/email', body)).status).toBe(422)
    expect((await request('/sign-in/email', body)).status).toBe(200)
    expect((await google(agreedOnGoogle)).location).toBe('/dashboard')
    expect(await records()).toEqual([
      { email, at: old.termsAcceptedAt, version: old.termsVersion },
    ])
  })

  it.each(['password', 'Google'])(
    'an invited person joins with a new account, by %s',
    async (way) => {
      const { auth, request, google } = await startServer(cloud)
      const owner = await request('/sign-up/email', {
        ...signUpBody,
        email: 'owner@example.com',
        agreeToTerms: true,
      })
      const headers = new Headers({ cookie: cookiesOf(owner) })
      const org = await auth.api.createOrganization({
        body: { name: 'Team', slug: 'team' },
        headers,
      })
      await auth.api.createInvitation({
        body: { email, role: 'member', organizationId: org.id },
        headers,
      })
      const [invite] = await getDb()
        .select({ id: invitation.id })
        .from(invitation)
        .where(eq(invitation.email, email))

      const cookie =
        way === 'Google'
          ? (await google(agreedOnGoogle)).cookie
          : cookiesOf(
              await request('/sign-up/email', {
                ...signUpBody,
                agreeToTerms: true,
              }),
            )
      await auth.api.acceptInvitation({
        body: { invitationId: invite!.id },
        headers: new Headers({ cookie }),
      })
      expect(await listMembers(org.id)).toHaveLength(2)
      expect(await records()).toEqual([
        agreed,
        { ...agreed, email: 'owner@example.com' },
      ])
    },
  )
})

describe('self-hosted', () => {
  it('signs up with a password, without a record', async () => {
    const { request } = await startServer({})
    expect((await request('/sign-up/email', signUpBody)).status).toBe(200)
    expect(await records()).toEqual([noRecord])
  })

  it('Google on the sign-in page creates an account, without a record', async () => {
    const { google } = await startServer({})
    expect((await google()).location).toBe('/dashboard')
    expect(await records()).toEqual([noRecord])
  })

  it.each(['/sign-in?redirect=%2Finvite%2F1', '/sign-up?invite=1'])(
    'invite-only: Google with an address that was not invited goes back to %s',
    async (errorCallbackURL) => {
      const { request, google } = await startServer({ SIGNUP_MODE: 'single' })
      await getDb().insert(organization).values({ name: 'Team', slug: 'team' })
      const { location, cookie } = await google({ errorCallbackURL })
      expect(location).toContain(`${errorCallbackURL}&error=INVITE_ONLY`)
      expect(cookie).not.toContain('session_token')

      const direct = await request('/sign-up/email', signUpBody)
      expect(direct.status).toBe(403)
      expect(await direct.json()).toMatchObject({
        message: 'This instance is invite-only.',
      })
      expect(await records()).toEqual([])
    },
  )
})
