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
import type { Env } from '#/server/env.ts'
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

/** What each new email is about. */
const hasAccount = {
  to: email,
  subject: 'You already have a HirePug account',
  text: `Someone tried to sign in to HirePug with Microsoft, using this email address. It already has an account, but Microsoft did not confirm that the address is theirs, so they were not signed in. If it was you, sign in with your password instead.

Sign in: http://localhost:3000/sign-in

If you have no password or forgot it, you can reset it there. If this was not you, you can ignore this email.`,
  html: expect.stringContaining('href="http://localhost:3000/sign-in"'),
}
const hasNoAccount = {
  to: email,
  subject: 'There is no HirePug account for this email address',
  text: `Someone tried to sign in to HirePug with Microsoft, using this email address, which has no account yet. If it was you, create an account first.

Create an account: http://localhost:3000/sign-up

If you were invited to a team, open the link in your invitation instead. If this was not you, you can ignore this email.`,
  html: expect.stringContaining('href="http://localhost:3000/sign-up"'),
}
const notInvited = {
  to: email,
  subject: 'There is no HirePug account for this email address',
  text: `Someone tried to sign in to HirePug with Microsoft, using this email address, which has no account yet. This HirePug is invite-only. If it was you, ask an owner or admin of your team to invite you.

If this was not you, you can ignore this email.`,
  html: expect.not.stringContaining('href'),
}
/** A company, and an invitation to it for each address. */
async function addTeam(...invited: string[]) {
  const [owner] = await getDb()
    .insert(user)
    .values({ name: 'Owner', email: 'owner@example.com', emailVerified: true })
    .returning()
  const [org] = await getDb()
    .insert(organization)
    .values({ name: 'Team', slug: 'team' })
    .returning()
  const ids: string[] = []
  for (const address of invited) {
    const [invite] = await getDb()
      .insert(invitation)
      .values({
        email: address,
        role: 'member',
        status: 'pending',
        organizationId: org!.id,
        inviterId: owner!.id,
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning()
    ids.push(invite!.id)
  }
  return { orgId: org!.id, ids }
}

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
    const { orgId, ids } = await addTeam(email)
    const callbackURL = `/invite/${ids[0]}`
    let { location, cookie } = await microsoft({ callbackURL })
    if (more !== confirmed) {
      expect(location).toBe(mustConfirm)
      const opened = await request(emailedPath())
      location = opened.headers.get('location')
      cookie = cookiesOf(opened)
    }
    expect(location).toBe(callbackURL)
    await auth.api.acceptInvitation({
      body: { invitationId: ids[0]! },
      headers: new Headers({ cookie }),
    })
    expect(await listMembers(orgId)).toHaveLength(1)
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
      expect(location).toBe(mustConfirm)
      expect(cookie).not.toContain('session_token')
      expect(await linked()).toEqual([])
      expect(send.mock.calls).toEqual([[hasAccount]])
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
      expect(location).toBe(more === confirmed ? notLinked : mustConfirm)
      expect(cookie).not.toContain('session_token')
      expect(send.mock.calls).toEqual(more === confirmed ? [] : [[hasAccount]])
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
    [
      'closed to it when the address was never verified',
      {},
      false,
      mustConfirm,
    ],
    // The link can have come from a stranger who typed this address.
    ['closed to it when its owner opened the link', {}, true, mustConfirm],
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

describe('an address that Microsoft did not confirm', () => {
  const invited = 'invited@example.com'
  const single = { SIGNUP_MODE: 'single' } as const
  const onSignUp = { ...agreed, errorCallbackURL: '/sign-up?invite=1' }

  it.each<[string, Partial<Env>, object, string[]]>([
    ['on sign-in on HirePug Cloud', cloud, {}, []],
    ['on sign-up on HirePug Cloud', cloud, onSignUp, []],
    ['on sign-in, self-hosted', {}, {}, []],
    ['on sign-up, self-hosted', {}, { errorCallbackURL: '/sign-up' }, []],
    ['on an invite-only instance', single, {}, [invited]],
  ])(
    'gets the same answer with and without an account, %s',
    async (_, settings, body, invitations) => {
      const { microsoft } = await startServer({ ...withMail, ...settings })
      await addTeam(...invitations)
      await addPerson('known@example.com', true)
      await addPerson('unverified@example.com', false)

      const answers = []
      for (const [index, address] of [
        'known@example.com',
        'unverified@example.com',
        'new@example.com',
        ...invitations,
      ].entries()) {
        for (const more of [{}, { email_verified: true }]) {
          says({ oid: `person-${index}`, email: address, ...more })
          const { answer, cookie, location } = await microsoft(body)
          expect(cookie).not.toContain('session_token')
          expect(location).toMatch(/[?&]error=email_not_verified$/)
          expect(location).not.toContain('error_description')
          answers.push(answer)
          expect(send).toHaveBeenCalledTimes(answers.length)
          expect(send.mock.lastCall![0].to).toBe(address)
        }
      }
      for (const answer of answers) expect(answer).toEqual(answers[0])
      expect(await getDb().select().from(session)).toEqual([])
    },
  )

  it.each<[string, Partial<Env>, boolean | null, object]>([
    ['with a verified account', cloud, true, hasAccount],
    ['with an account that is not verified', cloud, false, hasAccount],
    ['without an account', cloud, null, hasNoAccount],
    ['that was not invited', single, null, notInvited],
  ])(
    '%s gets one email for each attempt, with links of our own',
    async (_, settings, verified, message) => {
      const { microsoft } = await startServer({ ...withMail, ...settings })
      await addTeam()
      if (verified !== null) await addPerson(email, verified)
      const before = await people()

      const answers = []
      for (const times of [1, 2]) {
        const { answer, location } = await microsoft({
          callbackURL: '/dashboard?chosen=by-a-stranger',
        })
        expect(location).toBe(mustConfirm)
        answers.push(answer)
        expect(send).toHaveBeenCalledTimes(times)
        expect(send).toHaveBeenLastCalledWith(message)
      }
      send.mockRejectedValueOnce(new Error('no queue'))
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      answers.push((await microsoft()).answer)
      expect(log).toHaveBeenCalledWith(
        '[auth] could not queue an email:',
        expect.any(Error),
      )
      log.mockRestore()

      expect(answers[1]).toEqual(answers[0])
      expect(answers[2]).toEqual(answers[0])
      expect(await people()).toEqual(before)
      expect(await linked()).toEqual([])
      expect(await getDb().select().from(session)).toEqual([])
    },
  )

  it('gets the same answer when its account could not be made', async () => {
    const { microsoft } = await startServer(withMail)
    await addPerson('known@example.com', true)
    says({ email: 'known@example.com' })
    const { answer } = await microsoft()
    // Postgres refuses this name, as it refuses the second of two accounts.
    says({ name: 'Ada\0' })
    expect((await microsoft()).answer).toEqual(answer)
    expect(await people()).toHaveLength(1)
  })

  it('gets the same answer when the page to return to has an error', async () => {
    const { microsoft } = await startServer({ ...withMail, ...cloud })
    const errorCallbackURL = '/sign-in?error=a&error_description=b'
    const { answer, location } = await microsoft({ errorCallbackURL })
    expect(location).toBe(`${errorCallbackURL}&error=email_not_verified`)
    await addPerson(email, true)
    expect((await microsoft({ errorCallbackURL })).answer).toEqual(answer)
  })

  it('signs in who is connected already, also to a page that names an error', async () => {
    const { microsoft } = await startServer(withMail)
    await addPerson(email, true)
    says(confirmed)
    await microsoft()
    says({})
    const callbackURL = '/dashboard?error=account_not_linked'
    const { location, cookie } = await microsoft({ callbackURL })
    expect(location).toBe(callbackURL)
    expect(cookie).toContain('session_token')
    expect(send).not.toHaveBeenCalled()
  })

  it.each<[string, Partial<Env>, object, boolean, string]>([
    ['confirmed', cloud, confirmed, false, 'signup_disabled'],
    ['confirmed', single, confirmed, false, 'INVITE_ONLY'],
    ['confirmed', {}, confirmed, true, 'account_not_linked'],
    ['no email', cloud, {}, false, 'signup_disabled'],
    ['no email', single, {}, false, 'INVITE_ONLY'],
    ['no email', {}, {}, true, 'account_not_linked'],
  ])(
    'is told on the page when it is %s: %j',
    async (why, settings, more, exists, error) => {
      says(more)
      const { microsoft } = await startServer({
        EMAIL_DRIVER: why === 'confirmed' ? 'smtp' : 'console',
        ...settings,
      })
      await addTeam()
      if (exists) await addPerson(email, false)
      const { location, cookie } = await microsoft()
      expect(new URL(location!, 'http://x').searchParams.get('error')).toBe(
        error,
      )
      expect(cookie).not.toContain('session_token')
      expect(send).not.toHaveBeenCalled()
    },
  )

  it('cannot be asked about with a token instead of the page', async () => {
    const { request } = await startServer(withMail)
    await addPerson(email, true)
    const answers = []
    for (const address of [email, 'new@example.com']) {
      const response = await request('/sign-in/social', {
        provider: 'microsoft',
        idToken: { token: idToken({ oid: '1', email: address }) },
      })
      answers.push({ status: response.status, body: await response.json() })
    }
    expect(answers[0]).toMatchObject({
      status: 404,
      body: { code: 'ID_TOKEN_NOT_SUPPORTED' },
    })
    expect(answers[1]).toEqual(answers[0])
    expect(send).not.toHaveBeenCalled()
  })
})
