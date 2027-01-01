import { eq } from 'drizzle-orm'
import { inspect } from 'node:util'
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
import {
  beforeQuery,
  cookiesOf,
  idToken,
  startServer,
} from '../../test/auth-server.ts'

const send = vi.hoisted(() => vi.fn<typeof sendEmail>(async () => {}))
vi.mock('#/server/jobs/email.ts', () => ({ sendEmail: send }))

const email = 'ada@example.com'
const confirmed = { verified_primary_email: [email] }
const agreed = { requestSignUp: true, additionalData: { agreeToTerms: true } }
const cloud = { BILLING_ENABLED: true }
const withMail = { EMAIL_DRIVER: 'smtp' } as const

const errorPage = '/sign-in?redirect=%2Finvite%2F1&error='
const mustConfirm = `${errorPage}email_not_verified`
const notSent = `${errorPage}email_not_sent`
const failed = `${errorPage}internal_server_error`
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

If you have no password or forgot it, you can reset it there. If you were invited to a team, open the link in your invitation instead. If this was not you, you can ignore this email.`,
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
const notMade = {
  to: email,
  subject: 'We could not create your HirePug account',
  text: `Someone tried to create a HirePug account with Microsoft, using this email address, but something went wrong. No account was made. If it was you, please try again.

Try again: http://localhost:3000/sign-up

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

async function addPerson(address: string, emailVerified: boolean) {
  const [person] = await getDb()
    .insert(user)
    .values({ name: 'Old', email: address, emailVerified })
    .returning()
  if (emailVerified) return
  // Without a password, the account would count as one that is being made.
  await addPassword(person!.id)
}

const addPassword = (userId: string) =>
  getDb().insert(account).values({
    userId,
    accountId: userId,
    providerId: 'credential',
    password: 'hash',
  })

const noQueue = () => Promise.reject(new Error('no queue'))

/** What is logged as an error from here on. */
function errorLog() {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  return {
    text: () => inspect(spy.mock.calls, { depth: null }),
    [Symbol.dispose]: () => spy.mockRestore(),
  }
}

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

  it.each([undefined, '', '  '])(
    'without a name is called by the address: %j',
    async (name) => {
      says({ ...confirmed, name })
      const { microsoft } = await startServer({})
      await microsoft()
      expect(await getDb().select({ name: user.name }).from(user)).toEqual([
        { name: 'ada' },
      ])
    },
  )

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

  it.each([true, false])(
    'is known by a Microsoft account without an address only when verified: %s',
    async (verified) => {
      const { microsoft } = await startServer(withMail)
      says(verified ? confirmed : {})
      await microsoft()
      const everyone = () => getDb().select().from(user)
      const before = await everyone()
      await getDb().delete(session)
      send.mockClear()

      says({ email: undefined })
      const { location, cookie } = await microsoft()
      expect(await everyone()).toEqual(before)
      expect(cookie.includes('session_token')).toBe(verified)
      expect(await getDb().select().from(session)).toHaveLength(
        verified ? 1 : 0,
      )
      expect(location).toBe(
        verified ? '/dashboard' : `${errorPage}email_not_found`,
      )
      expect(send).not.toHaveBeenCalled()

      says({ oid: 'someone-else', email: undefined })
      expect((await microsoft()).location).toBe(`${errorPage}email_not_found`)
      expect(await everyone()).toEqual(before)
    },
  )

  /** Asks for a new password, and returns what changes it. */
  async function resetFor({
    request,
  }: Pick<Awaited<ReturnType<typeof startServer>>, 'request'>) {
    await request('/request-password-reset', {
      email,
      redirectTo: '/reset-password',
    })
    const token = /^\/reset-password\/([^?]+)/.exec(emailedPath())![1]
    return () =>
      request('/reset-password', { newPassword: 'correct horse', token })
  }

  /** For someone without a password who never verified their address. */
  async function opensWithNewPassword(
    server: Pick<Awaited<ReturnType<typeof startServer>>, 'request'>,
  ) {
    const reset = await resetFor(server)
    expect((await reset()).status).toBe(200)
    send.mockClear()
    const signedIn = await server.request('/sign-in/email', {
      email,
      password: 'correct horse',
      callbackURL: '/dashboard',
    })
    expect(signedIn.status).toBe(401)
    expect(send).toHaveBeenCalledTimes(1)
    const opened = await server.request(emailedPath())
    expect(opened.headers.get('location')).toBe('/dashboard')
    expect(cookiesOf(opened)).toContain('session_token')
  }

  it('has no session after a new password, also of a sign-in meanwhile', async () => {
    const { request, microsoft } = await startServer(withMail)
    says(confirmed)
    await microsoft()
    const reset = await resetFor({ request })
    let meanwhile: string | undefined
    const restore = beforeQuery('delete from "account"', async () => {
      meanwhile = (await microsoft()).cookie
    })
    expect((await reset()).status).toBe(200)
    restore()
    expect(meanwhile).toContain('session_token')
    expect(await getDb().select().from(session)).toEqual([])
    expect(await linked()).toEqual([])
    const signedIn = await request('/sign-in/email', {
      email,
      password: 'correct horse',
    })
    expect(signedIn.status).toBe(200)
  })

  it('has no session of a sign-in that a whole reset overtakes', async () => {
    const { request, microsoft } = await startServer(withMail)
    says(confirmed)
    await microsoft()
    const reset = await resetFor({ request })
    let status: number | undefined
    // After the last look at the connection.
    const restore = beforeQuery('insert into "session"', async () => {
      status = (await reset()).status
    })
    const { location, cookie } = await microsoft()
    restore()
    expect(status).toBe(200)
    expect(location).toBe(failed)
    expect(cookie).not.toContain('session_token')
    expect(await getDb().select().from(session)).toEqual([])
    expect(await linked()).toEqual([])

    expect((await microsoft()).location).toBe('/dashboard')
    expect(await getDb().select().from(session)).toHaveLength(1)
  })

  it('that is only half made gets one email, and opens with a new password', async () => {
    const { request, microsoft } = await startServer(withMail)
    await addPerson('known@example.com', true)
    says({ email: 'known@example.com' })
    const { answer } = await microsoft()
    send.mockClear()
    says({})
    using log = errorLog()
    const restore = beforeQuery('insert into "account"', () =>
      Promise.reject(new Error('no connections')),
    )
    expect((await microsoft()).answer).toEqual(answer)
    restore()
    expect(log.text()).toContain('no connections')
    expect(send.mock.calls).toEqual([[hasAccount]])
    expect(await people()).toContainEqual({ email, verified: false })
    expect(await linked()).toEqual([])

    await opensWithNewPassword({ request })
  })

  it('that lost Microsoft before it was verified opens with a new password', async () => {
    const { request, microsoft } = await startServer(withMail)
    await microsoft()
    expect(await linked()).toEqual([{ email }])
    says({ email: 'other@example.com' })
    await microsoft()
    expect(await linked()).not.toContainEqual({ email })

    await opensWithNewPassword({ request })
  })

  it.each([
    ['Microsoft cannot be removed', 'delete from "account"', 1],
    ['the sessions cannot be ended again', 'delete from "session"', 2],
  ])('says that the password is changed when %s', async (_, text, nth) => {
    const { request, microsoft } = await startServer(withMail)
    says(confirmed)
    await microsoft()
    const reset = await resetFor({ request })
    const [person] = await getDb().select({ id: user.id }).from(user)
    let restore = () => {}
    const fail = (left: number) => {
      const undo = beforeQuery(text, async () => {
        undo()
        if (left === 1) throw new Error('no connections')
        fail(left - 1)
      })
      restore = undo
    }
    fail(nth)
    using log = errorLog()
    const response = await reset()
    restore()
    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({ code: 'PASSWORD_CHANGED' })
    expect(log.text()).toContain('could not finish a password reset')
    expect(log.text()).toContain('no connections')
    expect(log.text()).not.toContain(email)
    expect(log.text()).not.toContain(person!.id)
    const signedIn = await request('/sign-in/email', {
      email,
      password: 'correct horse',
    })
    expect(signedIn.status).toBe(200)

    // The link is used by now.
    const again = await reset()
    expect(again.status).toBe(400)
    expect(await again.json()).toMatchObject({ code: 'INVALID_TOKEN' })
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

      const reset = await resetFor({ request })
      expect((await reset()).status).toBe(200)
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

describe('a query that fails', () => {
  const other = 'grace@example.com'

  it.each<[string, string, object]>([
    ['who is connected cannot be read', 'inner join "user"', {}],
    ['the connection stays', 'delete from "account"', { email: other }],
    ['the address stays unverified', 'update "user"', confirmed],
  ])('leads back to the page when %s', async (_, text, more) => {
    const { microsoft } = await startServer(withMail)
    await microsoft()
    says(more)
    using log = errorLog()
    const restore = beforeQuery(text, noConnections)
    const { answer, location, cookie } = await microsoft()
    restore()
    expect(answer.status).toBe(302)
    expect(location).toBe(failed)
    expect(cookie).not.toContain('session_token')
    expectOnlyTheReason(log.text())
    expect(await getDb().select().from(session)).toEqual([])
  })

  it('leads back to the page when it comes after the session', async () => {
    const { microsoft } = await startServer(withMail)
    says(confirmed)
    using log = errorLog()
    let restore = () => {}
    const undo = beforeQuery('insert into "session"', async () => {
      undo()
      restore = beforeQuery('inner join "user"', noConnections)
    })
    const { location, cookie } = await microsoft()
    restore()
    expect(location).toBe(failed)
    expect(cookie).not.toContain('session_token')
    expectOnlyTheReason(log.text())
    expect(await getDb().select().from(session)).toEqual([])
  })

  const noConnections = () => Promise.reject(new Error('no connections'))

  function expectOnlyTheReason(log: string) {
    expect(log).toContain('no connections')
    expect(log).not.toContain('ada-at-microsoft')
    expect(log).not.toContain('@example.com')
  }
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
      expect(answers[1]).toEqual(answers[0])
      expect(await people()).toEqual(before)
      expect(await linked()).toEqual([])
      expect(await getDb().select().from(session)).toEqual([])
    },
  )

  it('gets the same answer for everyone when no email can be queued', async () => {
    const known = 'known@example.com'
    const waiting = 'waiting@example.com'
    const answers: unknown[] = []
    send.mockImplementation(noQueue)
    using log = errorLog()
    for (const [settings, addresses] of [
      // The second time, `waiting` has an account but did not open the link.
      [{}, [known, waiting, waiting]],
      [cloud, [known, 'new@example.com']],
      [single, [known, 'new@example.com']],
    ] as const) {
      const { microsoft } = await startServer({ ...withMail, ...settings })
      await getDb().delete(user)
      await addPerson(known, true)
      if (settings === single) await addTeam()
      for (const address of addresses) {
        says({ oid: address, email: address })
        const { answer, location } = await microsoft()
        expect(location).toBe(notSent)
        answers.push(answer)
      }
    }
    // Also when the account cannot be made.
    const { microsoft } = await startServer(withMail)
    await getDb().delete(organization)
    says({ name: 'Ada\0' })
    answers.push((await microsoft()).answer)
    send.mockImplementation(async () => {})

    expect(answers).toHaveLength(8)
    for (const answer of answers) expect(answer).toEqual(answers[0])
    expect(log.text()).toContain('no queue')
    expect(log.text()).not.toContain('@example.com')
    expect(await getDb().select().from(session)).toEqual([])
  })

  it('gets the same answer when its account could not be made, and an email', async () => {
    const { microsoft } = await startServer(withMail)
    await addPerson('known@example.com', true)
    says({ email: 'known@example.com' })
    const { answer } = await microsoft()
    send.mockClear()
    // Postgres refuses this name.
    says({ name: 'Ada\0' })
    const callbackURL = '/dashboard?chosen=by-a-stranger'
    expect((await microsoft({ callbackURL })).answer).toEqual(answer)
    expect(await people()).toHaveLength(1)
    expect(send.mock.calls).toEqual([[notMade]])
  })

  it('gets only the email of the attempt that made the account', async () => {
    const { microsoft } = await startServer(withMail)
    let first: unknown
    const restore = beforeQuery('insert into "user"', async () => {
      first = (await microsoft()).answer
    })
    expect((await microsoft()).answer).toEqual(first)
    restore()
    expect(await people()).toEqual([{ email, verified: false }])
    expect(send.mock.calls.map(([{ subject }]) => subject)).toEqual([
      'Verify your email for HirePug',
    ])
  })

  it.each([true, false])(
    'gets one email when a whole attempt runs before Microsoft is connected, which works: %s',
    async (works) => {
      const { request, microsoft } = await startServer(withMail)
      let second: Awaited<ReturnType<typeof microsoft>> | undefined
      using log = errorLog()
      const restore = beforeQuery('insert into "account"', async () => {
        second = await microsoft()
        if (!works) throw new Error('no connections')
      })
      const first = await microsoft()
      restore()
      expect(first.location).toBe(mustConfirm)
      expect(second!.answer).toEqual(first.answer)
      expect(await getDb().select().from(session)).toEqual([])
      expect(await people()).toEqual([{ email, verified: false }])
      expect(send.mock.calls.map(([{ subject }]) => subject)).toEqual([
        works ? 'Verify your email for HirePug' : hasAccount.subject,
      ])
      expect(log.text().includes('no connections')).toBe(!works)
      if (!works) return

      const opened = await request(emailedPath())
      expect(opened.headers.get('location')).toBe('/dashboard')
      expect(cookiesOf(opened)).toContain('session_token')
    },
  )

  it('gets one email when Microsoft is connected just before the second attempt asks for a password', async () => {
    const { microsoft } = await startServer(withMail)
    let second: ReturnType<typeof microsoft> | undefined
    let restore = () => {}
    const undo = beforeQuery('insert into "account"', () => {
      undo()
      // The first attempt waits here until the second one gets to its query.
      return new Promise<void>((goOn) => {
        restore = beforeQuery('not exists', () => {
          goOn()
          return first
        })
        second = microsoft()
      })
    })
    const first = microsoft()
    const { answer, location } = await first
    expect(location).toBe(mustConfirm)
    expect((await second!).answer).toEqual(answer)
    restore()
    expect(await linked()).toEqual([{ email }])
    expect(await getDb().select().from(session)).toEqual([])
    expect(send.mock.calls.map(([{ subject }]) => subject)).toEqual([
      'Verify your email for HirePug',
    ])
  })

  it.each([
    ['only another Microsoft account', 50, false, []],
    ['only another Microsoft account', 70, false, [[hasAccount]]],
    ['a password too', 5, true, [[hasAccount]]],
    ['a password too', 70, true, [[hasAccount]]],
  ])(
    'with %s, made %i seconds ago, gets the right email',
    async (_, seconds, password, emails) => {
      const { microsoft } = await startServer(withMail)
      const { answer } = await microsoft()
      const [person] = await getDb()
        .update(user)
        .set({ createdAt: new Date(Date.now() - seconds * 1000) })
        .returning()
      if (password) await addPassword(person!.id)
      send.mockClear()
      says({ oid: 'someone-else-at-microsoft' })
      expect((await microsoft()).answer).toEqual(answer)
      expect(send.mock.calls).toEqual(emails)
    },
  )

  it('gets an email about a half-made account again after a minute', async () => {
    const { microsoft } = await startServer(withMail)
    using _log = errorLog()
    const restore = beforeQuery('insert into "account"', () =>
      Promise.reject(new Error('no connections')),
    )
    const { answer } = await microsoft()
    restore()
    send.mockClear()
    for (const [seconds, emails] of [
      [50, []],
      [70, [[hasAccount]]],
    ] as const) {
      await getDb()
        .update(user)
        .set({ createdAt: new Date(Date.now() - seconds * 1000) })
      expect((await microsoft()).answer).toEqual(answer)
      expect(send.mock.calls).toEqual(emails)
    }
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

describe('a second step does not tell a stranger who has an account', () => {
  const own = 'stranger@example.com'
  const confirmedAsOwn = { email: own, verified_primary_email: [own] }
  const onSignUp = { ...agreed, errorCallbackURL: '/sign-up' }

  it.each<[string, Partial<Env>, object, object, object]>(
    [
      ['HirePug Cloud', cloud, onSignUp] as const,
      ['self-hosted', {}, {}] as const,
    ].flatMap(([where, settings, first]) =>
      [
        ['from Sign in', {}] as const,
        ['from Sign up', onSignUp] as const,
      ].flatMap(([from, second]) =>
        [
          ['confirmed', confirmedAsOwn] as const,
          ['not confirmed', { email: own }] as const,
          ['missing', { email: undefined }] as const,
        ].map(
          ([which, more]): [string, Partial<Env>, object, object, object] => [
            `${where}, ${from}, ${which}`,
            settings,
            first,
            second,
            more,
          ],
        ),
      ),
    ),
  )('with another address: %s', async (_, settings, first, second, more) => {
    const { request, microsoft } = await startServer({
      ...withMail,
      ...settings,
    })
    const seen = []
    for (const verified of [true, false, null]) {
      await getDb().delete(user)
      if (verified !== null) await addPerson(email, verified)
      says({})
      const one = await microsoft(first)
      expect(one.location).toMatch(/error=email_not_verified$/)
      const path = verified === null ? emailedPath() : undefined
      send.mockClear()

      says(more)
      const two = await microsoft(second)
      seen.push({
        answers: [one.answer, two.answer].map(({ status, headers }) => ({
          status,
          // The token of a new session differs each time.
          headers: headers.map(([name, value]) => [
            name,
            value.replace(/(session_token=)[^;]+/, '$1'),
          ]),
        })),
        emails: send.mock.calls.map(([{ to, subject }]) => [to, subject]),
        others: (await people()).filter((person) => person.email !== email),
      })
      expect(await linked()).not.toContainEqual(
        'email' in more && more.email ? { email } : { email: own },
      )

      if (path) {
        expect(await people()).toContainEqual({ email, verified: false })
        const opened = await request(path)
        expect(opened.headers.get('location')).toBe('/dashboard')
        expect(cookiesOf(opened)).toContain('session_token')
        expect(await people()).toContainEqual({ email, verified: true })
      }
    }
    expect(seen[1]).toEqual(seen[0])
    expect(seen[2]).toEqual(seen[0])
  })

  it('but who confirms the same address is signed in, also in capitals', async () => {
    const { microsoft } = await startServer(withMail)
    await microsoft()
    says({ email: 'ADA@Example.com', verified_primary_email: [email] })
    send.mockClear()
    expect((await microsoft()).location).toBe('/dashboard')
    expect(await people()).toEqual([{ email, verified: true }])
    expect(send).not.toHaveBeenCalled()
  })
})

it('an address with an account gets an email after signing up with a password', async () => {
  await addPerson(email, true)
  const { request } = await startServer(withMail)
  const response = await request('/sign-up/email', {
    name: 'Ada',
    email,
    password: 'correct horse',
    callbackURL: '/dashboard?chosen=by-a-stranger',
  })
  expect(response.status).toBe(200)
  expect(send.mock.calls).toEqual([
    [
      {
        ...hasAccount,
        text: `Someone tried to sign up with this email address, which already has an account. If it was you, sign in instead.

Sign in: http://localhost:3000/sign-in

If you forgot your password, you can reset it there. If you were invited to a team, open the link in your invitation instead. If this was not you, you can ignore this email.`,
      },
    ],
  ])
})

describe('a link to verify an address', () => {
  it.each(['/dashboard', '/dashboard/candidates?q=a&error=b', '/invite/1'])(
    'that does not work leads to Sign in, and then to %s',
    async (callbackURL) => {
      const { request, microsoft } = await startServer(withMail)
      await microsoft({ callbackURL })
      const path = emailedPath()
      const open = async (link: string) => {
        const response = await request(link)
        expect(response.status).toBe(302)
        return new URL(response.headers.get('location')!, 'http://x')
      }

      const changed = await open(path.replace(/token=[^&]+/, '$&x'))
      expect(changed.pathname).toBe('/sign-in')
      expect([...changed.searchParams]).toEqual([
        ['redirect', callbackURL],
        ['error', 'INVALID_TOKEN'],
      ])

      vi.useFakeTimers({
        now: Date.now() + 2 * 60 * 60 * 1000,
        toFake: ['Date'],
      })
      const expired = await open(path)
      vi.useRealTimers()
      expect(expired.pathname).toBe('/sign-in')
      expect([...expired.searchParams]).toEqual([
        ['redirect', callbackURL],
        ['error', 'TOKEN_EXPIRED'],
      ])
      expect(await getDb().select().from(session)).toEqual([])

      const works = await request(path)
      expect(works.headers.get('location')).toBe(callbackURL)
      expect(cookiesOf(works)).toContain('session_token')
      // Once more, now that the address is verified.
      expect((await request(path)).headers.get('location')).toBe(callbackURL)
    },
  )

  it('that was cut off, or whose account is gone, leads to Sign in too', async () => {
    const { request, microsoft } = await startServer(withMail)
    await microsoft()
    const path = emailedPath()
    await getDb().delete(user)
    for (const [link, search] of [
      [path, 'redirect=%2Fdashboard&error=USER_NOT_FOUND'],
      [path.replace(/&callbackURL.*/, ''), 'error=invalid_link'],
      ['/verify-email', 'error=invalid_link'],
    ] as const) {
      const response = await request(link)
      expect(response.status).toBe(302)
      expect(response.headers.get('location')).toBe(`/sign-in?${search}`)
    }
  })
})
