import { inspect } from 'node:util'
import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '#/server/db/client.ts'
import {
  auditLog,
  member,
  organization,
  session,
  user,
} from '#/server/db/schema.ts'
import type { sendEmail } from '#/server/jobs/email.ts'
import { beforeQuery, cookiesOf, startServer } from '../../test/auth-server.ts'

const send = vi.hoisted(() => vi.fn<typeof sendEmail>(async () => {}))
vi.mock('#/server/jobs/email.ts', () => ({ sendEmail: send }))

const verified = 'verified@example.com'
const unverified = 'unverified@example.com'
const fresh = 'new@example.com'
const password = 'correct horse'
const withMail = { EMAIL_DRIVER: 'smtp' } as const
const refused = {
  code: 'INVALID_EMAIL_OR_PASSWORD',
  message:
    'Invalid email or password. If you just signed up, open the link that we sent you first. If that does not help, reset your password.',
}

type Server = Awaited<ReturnType<typeof startServer>>

/** All that a stranger sees. The text of the body shows the order of its keys
 * too, but not the id and the times. */
async function answerOf(response: Response) {
  return {
    status: response.status,
    statusText: response.statusText,
    headers: [...response.headers],
    body: (await response.text())
      .replace(/"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f-]{17}"/g, '"id"')
      .replace(/"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z"/g, '"time"'),
  }
}

const signUp = ({ request }: Server, email: string, more: object = {}) =>
  request('/sign-up/email', { name: 'Ada', email, password, ...more })

const signIn = ({ request }: Server, email: string, more: object = {}) =>
  request('/sign-in/email', { email, password, ...more })

const emails = () => send.mock.calls.map(([{ to, subject }]) => [to, subject])

/** The path of the link in the newest email. */
const emailedPath = () =>
  /\/api\/auth(\S+)/.exec(send.mock.lastCall![0].text)![1]!

/** Two accounts with another password than the stranger's. */
async function addPeople(server: Server) {
  for (const email of [verified, unverified]) {
    await signUp(server, email, { password: 'their own password' })
  }
  await getDb()
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.email, verified))
  send.mockClear()
}

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  send.mockReset()
  send.mockImplementation(async () => {})
})

describe('signing in', () => {
  it('after signing up gives everyone the same answer', async () => {
    const server = await startServer(withMail)
    await addPeople(server)
    const answers = []
    for (const email of [verified, unverified, fresh]) {
      await signUp(server, email)
      answers.push(await answerOf(await signIn(server, email)))
    }
    // Nobody has the first. The others have another password.
    for (const email of ['nobody@example.com', verified, unverified, fresh]) {
      const response = await signIn(server, email, { password: 'wrong horse' })
      answers.push(await answerOf(response))
    }
    expect(answers[0]!.status).toBe(401)
    expect(JSON.parse(answers[0]!.body)).toEqual(refused)
    for (const answer of answers) expect(answer).toEqual(answers[0])
    expect(await getDb().select().from(session)).toEqual([])
  })

  it('sends the link again for the right password only', async () => {
    const server = await startServer(withMail)
    await signUp(server, fresh)
    send.mockClear()
    const callbackURL = '/dashboard/jobs?a=b'
    await signIn(server, fresh, { password: 'wrong horse', callbackURL })
    expect(send).not.toHaveBeenCalled()
    await signIn(server, fresh, { callbackURL })
    expect(emails()).toEqual([[fresh, 'Verify your email for HirePug']])

    const opened = await server.request(emailedPath())
    expect(opened.headers.get('location')).toBe(callbackURL)
    expect(cookiesOf(opened)).toContain('session_token')
    expect((await signIn(server, fresh)).status).toBe(200)
  })

  it('gives the same answer when the link cannot be queued', async () => {
    const server = await startServer(withMail)
    await signUp(server, fresh)
    const answer = await answerOf(await signIn(server, 'nobody@example.com'))
    send.mockRejectedValue(new Error('no queue'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await answerOf(await signIn(server, fresh))).toEqual(answer)
    expect(inspect(log.mock.calls)).toContain('no queue')
    log.mockRestore()
  })

  it('counts as failed in the audit log for a wrong password only', async () => {
    const server = await startServer(withMail)
    await signUp(server, fresh)
    const [person] = await getDb().select().from(user)
    const [org] = await getDb()
      .insert(organization)
      .values({ name: 'Team', slug: 'team' })
      .returning()
    await getDb()
      .insert(member)
      .values({ organizationId: org!.id, userId: person!.id, role: 'member' })
    const entries = () => getDb().select({ type: auditLog.type }).from(auditLog)
    await signIn(server, fresh)
    expect(await entries()).toEqual([])
    await signIn(server, fresh, { password: 'wrong horse' })
    expect(await entries()).toEqual([{ type: 'sign_in_failed' }])
  })

  it('refuses a page that no link can lead to, also for a wrong password', async () => {
    const server = await startServer(withMail)
    await signUp(server, fresh)
    const callbackURL = '/dashboard?a=\ud800'
    const answers = []
    for (const guess of [password, 'wrong horse']) {
      const response = await signIn(server, fresh, {
        callbackURL,
        password: guess,
      })
      answers.push(await answerOf(response))
    }
    expect(answers[0]!.status).toBe(400)
    expect(answers[1]).toEqual(answers[0])
  })

  it('says no more than before without email', async () => {
    const server = await startServer({ EMAIL_DRIVER: 'console' })
    expect((await signUp(server, fresh)).status).toBe(200)
    const wrong = await signIn(server, fresh, { password: 'wrong horse' })
    expect(wrong.status).toBe(401)
    expect(await wrong.json()).toEqual({
      ...refused,
      message: 'Invalid email or password',
    })
    const again = await signUp(server, fresh)
    expect(again.status).toBe(422)
    expect(await again.json()).toMatchObject({
      code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL',
    })
  })
})

describe('signing up', () => {
  const image = 'https://example.com/ada.jpg'

  it.each<[string, object, number]>([
    ['an ordinary name', {}, 200],
    ['an image', { image }, 200],
    ['an empty image', { image: '' }, 200],
    ['spaces around the name', { name: '  Ada  ' }, 200],
    ['a long name', { name: 'a'.repeat(100) }, 200],
    ['a space where it is cut', { name: `${'a'.repeat(79)} b` }, 200],
    ['an emoji where it is cut', { name: `${'a'.repeat(79)}\u{1f436}` }, 200],
    ['U+0000 in the name', { name: 'Ada\0' }, 400],
    ['half an emoji in the name', { name: 'Ada\ud83d' }, 400],
    ['U+0000 in the image', { image: `${image}\0` }, 400],
    ['a page that no link can lead to', { callbackURL: '/a?\ud800' }, 400],
  ])('gives everyone the same answer: %s', async (_, more, status) => {
    const server = await startServer(withMail)
    await addPeople(server)
    const answers = []
    for (const email of [verified, unverified, fresh]) {
      const { body, ...rest } = await answerOf(
        await signUp(server, email, more),
      )
      answers.push({ ...rest, body: body.replace(email, 'address') })
    }
    expect(answers[0]!.status).toBe(status)
    expect(answers[1]).toEqual(answers[0])
    expect(answers[2]).toEqual(answers[0])
    expect(emails()).toEqual(
      status === 200
        ? [
            [verified, 'You already have a HirePug account'],
            [unverified, 'You already have a HirePug account'],
            [fresh, 'Verify your email for HirePug'],
          ]
        : [],
    )
  })

  it.each(['', '   '])(
    'without a name is called by the address: %j',
    async (name) => {
      const server = await startServer(withMail)
      await addPeople(server)
      for (const [email, called] of [
        [verified, 'verified'],
        [fresh, 'new'],
      ] as const) {
        const response = await signUp(server, email, { name })
        expect(await response.json()).toMatchObject({ user: { name: called } })
      }
    },
  )

  it('gives the same answer to an attempt that another one overtakes', async () => {
    const server = await startServer(withMail)
    const first = await answerOf(await signUp(server, fresh))
    await getDb().delete(user)
    send.mockClear()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const answers: unknown[] = []
    const restore = beforeQuery('insert into "user"', async () => {
      answers.push(await answerOf(await signUp(server, fresh)))
    })
    answers.push(await answerOf(await signUp(server, fresh)))
    restore()
    log.mockRestore()
    expect(answers).toEqual([first, first])
    expect(emails()).toEqual([
      [fresh, 'Verify your email for HirePug'],
      [fresh, 'You already have a HirePug account'],
    ])
  })
})
