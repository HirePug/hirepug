import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '#/server/db/client.ts'
import { listMembers } from '#/server/db/organizations.ts'
import {
  account,
  invitation,
  organization,
  session,
  user,
} from '#/server/db/schema.ts'
import type { sendEmail } from '#/server/jobs/email.ts'
import { cookiesOf, idToken, startServer } from '../../test/auth-server.ts'

const send = vi.hoisted(() => vi.fn<typeof sendEmail>(async () => {}))
vi.mock('#/server/jobs/email.ts', () => ({ sendEmail: send }))

const email = 'ada@example.com'
const confirmed = { verified_primary_email: [email] }
const agreed = { requestSignUp: true, additionalData: { agreeToTerms: true } }
const cloud = { BILLING_ENABLED: true }
const withMail = { EMAIL_DRIVER: 'smtp' } as const

const errorPage = '/sign-in?redirect=%2Finvite%2F1&error='
const mustConfirm = `${errorPage}email_not_verified`
const notLinked = `${errorPage}account_not_linked`

/** What Microsoft says about the person. */
let claims: object
const says = (more: object) => {
  claims = {
    oid: 'ada-at-microsoft',
    name: 'Ada',
    email,
    picture: 'https://example.com/ada.jpg',
    ...more,
  }
}

const people = () =>
  getDb()
    .select({ email: user.email, verified: user.emailVerified })
    .from(user)
    .orderBy(user.email)

const linked = () =>
  getDb()
    .select({ email: user.email })
    .from(account)
    .innerJoin(user, eq(user.id, account.userId))
    .where(eq(account.providerId, 'microsoft'))

const addPerson = (address: string, emailVerified: boolean) =>
  getDb().insert(user).values({ name: 'Old', email: address, emailVerified })

/** The path of the link in the newest email. */
function emailedPath() {
  const { text } = send.mock.lastCall![0]
  return /\/api\/auth(\S+)/.exec(text)![1]!
}

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  send.mockClear()
  says({})
  // Anything else, such as asking for a photo, fails the test.
  const asked: string[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    asked.push(input instanceof Request ? input.url : String(input))
    return Response.json({ access_token: 'token', id_token: idToken(claims) })
  })
  return () => {
    vi.unstubAllGlobals()
    expect(new Set(asked)).toEqual(
      new Set(
        asked.length
          ? ['https://login.microsoftonline.com/common/oauth2/v2.0/token']
          : [],
      ),
    )
  }
})

it('asks Microsoft for the name and address only, and stores no photo', async () => {
  const { microsoft } = await startServer({})
  const { url } = await microsoft()
  expect(url.host).toBe('login.microsoftonline.com')
  expect(url.searchParams.get('scope')!.split(' ').sort()).toEqual([
    'email',
    'openid',
    'profile',
  ])
  expect(url.searchParams.get('prompt')).toBe('select_account')
  expect(url.searchParams.get('redirect_uri')).toBe(
    'http://localhost:3000/api/auth/callback/microsoft',
  )
  expect(await getDb().select({ image: user.image }).from(user)).toEqual([
    { image: null },
  ])
})

describe('a new person', () => {
  it.each([
    ['verified_primary_email', email],
    ['verified_primary_email', 'ADA@Example.com'],
    ['verified_secondary_email', email],
  ])('is signed in at once with %s: %s', async (claim, address) => {
    says({ [claim]: ['other@example.com', address], email_verified: false })
    const { microsoft } = await startServer(withMail)
    const { location, cookie } = await microsoft()
    expect(location).toBe('/dashboard')
    expect(cookie).toContain('session_token')
    expect(await people()).toEqual([{ email, verified: true }])
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    {},
    { email_verified: true },
    { verified_primary_email: ['other@example.com'], email_verified: true },
  ])('confirms the address by email first: %j', async (more) => {
    says(more)
    const { request, microsoft } = await startServer(withMail)
    const body = { callbackURL: '/dashboard/jobs' }
    for (const times of [1, 2]) {
      const { location, cookie } = await microsoft(body)
      expect(location).toBe(mustConfirm)
      expect(cookie).not.toContain('session_token')
      expect(send).toHaveBeenCalledTimes(times)
      expect(send).toHaveBeenLastCalledWith(
        expect.objectContaining({
          to: email,
          subject: 'Verify your email for HirePug',
        }),
      )
    }
    expect(await people()).toEqual([{ email, verified: false }])
    expect(await getDb().select().from(session)).toEqual([])

    const opened = await request(emailedPath())
    expect(opened.headers.get('location')).toBe('/dashboard/jobs')
    expect(cookiesOf(opened)).toContain('session_token')
    expect((await microsoft(body)).location).toBe('/dashboard/jobs')
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('is signed in at once when no email can be sent', async () => {
    const { microsoft } = await startServer({ EMAIL_DRIVER: 'console' })
    const { location, cookie } = await microsoft()
    expect(location).toBe('/dashboard')
    expect(cookie).toContain('session_token')
    expect(send).not.toHaveBeenCalled()
  })

  it('without an email address gets no account', async () => {
    says({ email: undefined, email_verified: true })
    const { microsoft } = await startServer({})
    const { location, cookie } = await microsoft()
    expect(location).toBe(`${errorPage}email_not_found`)
    expect(cookie).not.toContain('session_token')
    expect(await people()).toEqual([])
  })

  it('who was not invited gets no account on an invite-only instance', async () => {
    says(confirmed)
    const { microsoft } = await startServer({ SIGNUP_MODE: 'single' })
    await getDb().insert(organization).values({ name: 'Team', slug: 'team' })
    const { location, cookie } = await microsoft()
    expect(location).toContain(`${errorPage}INVITE_ONLY`)
    expect(cookie).not.toContain('session_token')
    expect(await people()).toEqual([])
  })

  it('gets no account from the sign-in page on HirePug Cloud', async () => {
    says(confirmed)
    const { microsoft } = await startServer(cloud)
    expect((await microsoft()).location).toBe(`${errorPage}signup_disabled`)
    expect(await people()).toEqual([])
  })

  it('agrees to the terms on HirePug Cloud, which is recorded', async () => {
    says(confirmed)
    const { request, microsoft } = await startServer(cloud)
    const refused = await request('/sign-in/social', {
      provider: 'microsoft',
      requestSignUp: true,
    })
    expect(refused.status).toBe(400)

    expect((await microsoft(agreed)).location).toBe('/dashboard')
    expect(
      await getDb()
        .select({ at: user.termsAcceptedAt, version: user.termsVersion })
        .from(user),
    ).toEqual([{ at: expect.any(Date), version: expect.any(String) }])
  })

  it.each([
    ['at once', confirmed],
    ['after confirming the address', {}],
  ])('joins by invitation, %s', async (_, more) => {
    says(more)
    const { auth, request, microsoft } = await startServer({
      ...withMail,
      SIGNUP_MODE: 'single',
    })
    const [owner] = await getDb()
      .insert(user)
      .values({
        name: 'Owner',
        email: 'owner@example.com',
        emailVerified: true,
      })
      .returning()
    const [org] = await getDb()
      .insert(organization)
      .values({ name: 'Team', slug: 'team' })
      .returning()
    const [invite] = await getDb()
      .insert(invitation)
      .values({
        email,
        role: 'member',
        status: 'pending',
        organizationId: org!.id,
        inviterId: owner!.id,
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning()

    const callbackURL = `/invite/${invite!.id}`
    let { location, cookie } = await microsoft({ callbackURL })
    if (more !== confirmed) {
      expect(location).toBe(mustConfirm)
      const opened = await request(emailedPath())
      location = opened.headers.get('location')
      cookie = cookiesOf(opened)
    }
    expect(location).toBe(callbackURL)
    await auth.api.acceptInvitation({
      body: { invitationId: invite!.id },
      headers: new Headers({ cookie }),
    })
    expect(await listMembers(org!.id)).toHaveLength(1)
  })
})

describe('an account that exists', () => {
  it.each([{}, { email_verified: true }])(
    'is not opened by an address that Microsoft did not confirm: %j',
    async (more) => {
      says(more)
      await addPerson(email, true)
      const { microsoft } = await startServer(withMail)
      const { location, cookie } = await microsoft()
      expect(location).toBe(notLinked)
      expect(cookie).not.toContain('session_token')
      expect(await linked()).toEqual([])
      expect(send).not.toHaveBeenCalled()
    },
  )

  it.each(['verified_primary_email', 'verified_secondary_email'])(
    'is opened by an address in %s',
    async (claim) => {
      says({ [claim]: [email] })
      await addPerson(email, true)
      const { microsoft } = await startServer(withMail)
      const { location, cookie } = await microsoft()
      expect(location).toBe('/dashboard')
      expect(cookie).toContain('session_token')
      expect(await linked()).toEqual([{ email }])
      expect(await people()).toHaveLength(1)
    },
  )

  it.each([{}, { email_verified: true }, confirmed])(
    'stays closed when its own address was never verified: %j',
    async (more) => {
      says(more)
      await addPerson(email, false)
      const { microsoft } = await startServer(withMail)
      const { location, cookie } = await microsoft()
      expect(location).toBe(notLinked)
      expect(cookie).not.toContain('session_token')
      expect(await linked()).toEqual([])
      expect(await people()).toEqual([{ email, verified: false }])
    },
  )

  it('stays the same when the address at Microsoft changes', async () => {
    const other = 'grace@example.com'
    says(confirmed)
    await addPerson(other, true)
    const { microsoft } = await startServer(withMail)
    await microsoft()
    for (const address of ['new@example.com', other]) {
      says({ email: address, verified_primary_email: [address] })
      expect((await microsoft()).location).toBe('/dashboard')
    }
    const signedIn = await getDb()
      .select({ email: user.email })
      .from(session)
      .innerJoin(user, eq(user.id, session.userId))
    expect(signedIn).toEqual([{ email }, { email }, { email }])
    expect(await linked()).toEqual([{ email }])
    expect(await people()).toHaveLength(2)
  })

  it.each([
    ['closed to it when the address was never verified', {}, false, notLinked],
    // The link can have come from a stranger who typed this address.
    ['closed to it when its owner opened the link', {}, true, notLinked],
    ['open to it when it confirms the address', confirmed, false, '/dashboard'],
  ])(
    'loses Microsoft with a new password, and is %s',
    async (_, more, opensLink, next) => {
      says(more)
      const { request, microsoft } = await startServer(withMail)
      await microsoft()
      if (opensLink) {
        await request(emailedPath())
        expect((await microsoft()).location).toBe('/dashboard')
      }
      expect(await linked()).toEqual([{ email }])

      await request('/request-password-reset', {
        email,
        redirectTo: '/reset-password',
      })
      const token = /^\/reset-password\/([^?]+)/.exec(emailedPath())![1]
      const reset = await request('/reset-password', {
        newPassword: 'correct horse',
        token,
      })
      expect(reset.status).toBe(200)
      expect(await linked()).toEqual([])
      expect(await getDb().select().from(session)).toEqual([])
      // The new password is there.
      expect(
        await getDb()
          .select({ id: account.id })
          .from(account)
          .where(eq(account.providerId, 'credential')),
      ).toHaveLength(1)

      const { location, cookie } = await microsoft()
      expect(location).toBe(next)
      expect(cookie.includes('session_token')).toBe(next === '/dashboard')
    },
  )
})
