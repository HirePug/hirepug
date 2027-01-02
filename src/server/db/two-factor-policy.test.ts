import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isOver } from '#/lib/two-factor-policy.ts'
import { findFileForUser } from '#/server/db/applications.ts'
import { listAuditLog } from '#/server/db/audit.ts'
import { getDb } from '#/server/db/client.ts'
import {
  findMembership,
  listTwoFactorRequirements,
} from '#/server/db/organizations.ts'
import {
  emailTemplateFile,
  file,
  member,
  organization,
  user,
} from '#/server/db/schema.ts'
import { setTwoFactorRequired } from '#/server/db/two-factor-policy.ts'
import type { sendEmail } from '#/server/jobs/email.ts'

const send = vi.hoisted(() => vi.fn<typeof sendEmail>(async () => {}))
vi.mock('#/server/jobs/email.ts', () => ({ sendEmail: send }))

const start = new Date('2027-01-01T10:00:00Z')
const day = 86_400_000
const after = (days: number, ms = 0) =>
  new Date(start.getTime() + days * day + ms)

// Ada has two-factor sign-in. Cem has not.
let ada: string
let cem: string
let acme: string

async function addPerson(name: string, twoFactorEnabled = false) {
  const [row] = await getDb()
    .insert(user)
    .values({ name, email: `${name}@x.com`, twoFactorEnabled })
    .returning()
  return row!.id
}

const join = (userId: string, organizationId: string, createdAt: Date) =>
  getDb()
    .insert(member)
    .values({ userId, organizationId, createdAt, role: 'owner' })

async function addCompany(name: string) {
  const [row] = await getDb()
    .insert(organization)
    .values({ name, slug: name.toLowerCase() })
    .returning()
  return row!.id
}

/** Whether someone can open the organization at a moment. */
async function opens(userId: string, at: Date, orgId = acme) {
  vi.setSystemTime(at)
  return !isOver((await findMembership(userId, orgId))!.twoFactorDue)
}

const require = (required = true) => setTwoFactorRequired(acme, ada, required)

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: start })
  send.mockClear()
  await getDb().delete(organization)
  await getDb().delete(user)
  ada = await addPerson('ada', true)
  cem = await addPerson('cem')
  acme = await addCompany('Acme')
  await join(ada, acme, after(-100))
  await join(cem, acme, after(-50))
})
afterEach(() => vi.useRealTimers())

it('lets a member without it in until just before 7 days', async () => {
  expect(await opens(cem, after(1000))).toBe(true)
  vi.setSystemTime(start)
  expect(await require()).toEqual(start)
  expect(await opens(cem, start)).toBe(true)
  expect(await opens(cem, after(7, -1))).toBe(true)
  expect(await opens(cem, after(7))).toBe(false)
  expect(await opens(ada, after(1000))).toBe(true)

  // For who joined later, from then on.
  const dora = await addPerson('dora')
  await join(dora, acme, after(3))
  expect(await opens(dora, after(10, -1))).toBe(true)
  expect(await opens(dora, after(10))).toBe(false)
})

it('follows who turns their own on or off, without new days', async () => {
  await require()
  const turn = (twoFactorEnabled: boolean) =>
    getDb().update(user).set({ twoFactorEnabled }).where(eq(user.id, cem))
  await turn(true)
  expect(await opens(cem, after(9))).toBe(true)
  await turn(false)
  expect(await opens(cem, after(6))).toBe(true)
  expect(await opens(cem, after(9))).toBe(false)
})

it('starts new days only when it was stopped before', async () => {
  await require()
  vi.setSystemTime(after(5))
  expect(await require()).toEqual(start)
  expect(await opens(cem, after(7))).toBe(false)

  expect(await require(false)).toBeNull()
  expect(await require(false)).toBeNull()
  expect(await opens(cem, after(8))).toBe(true)
  expect(await require()).toEqual(after(8))
  expect(await opens(cem, after(15, -1))).toBe(true)
  expect(await opens(cem, after(15))).toBe(false)

  const { rows } = await listAuditLog(acme, { group: 'Sign-ins' })
  expect(rows.map(({ type, actor }) => [type, actor])).toEqual([
    ['two_factor_required', 'ada'],
    ['two_factor_not_required', 'ada'],
    ['two_factor_required', 'ada'],
  ])
  expect(send).toHaveBeenCalledTimes(2)
})

it('emails each member without it once', async () => {
  await addPerson('stranger')
  // Two at once count as one.
  await Promise.all([require(), require()])
  expect(send).toHaveBeenCalledTimes(1)
  const [email] = send.mock.calls[0]!
  expect(email).toMatchObject({
    to: 'cem@x.com',
    subject: 'Acme requires two-factor sign-in',
    text: [
      'Acme now asks everyone on its team for a code from an authenticator app when they sign in. Set it up by 8 January 2027. After that you cannot open Acme in HirePug until you do.',
      'Set up two-factor sign-in: http://localhost:3000/dashboard/profile',
      'Two-factor sign-in is a setting of your account, so once it is on, every sign-in asks for a code.',
    ].join('\n\n'),
  })
  await require(false)
  expect(send).toHaveBeenCalledTimes(1)
})

it('changes nothing when an email cannot be queued', async () => {
  send.mockRejectedValueOnce(new Error('The queue is gone'))
  await expect(require()).rejects.toThrow('The queue is gone')
  expect(await listTwoFactorRequirements(cem)).toEqual([])
  expect((await listAuditLog(acme)).rows).toEqual([])
})

it('says which organizations require it, also to who has it', async () => {
  await require()
  const bolt = await addCompany('Bolt')
  await join(ada, bolt, start)
  expect(await listTwoFactorRequirements(ada)).toEqual([
    { id: acme, name: 'Acme', deadline: after(7) },
  ])
  await join(cem, bolt, start)
  expect(await opens(cem, after(8), bolt)).toBe(true)
  expect(await opens(cem, after(8))).toBe(false)
})

it('closes the files of the organization', async () => {
  const [saved] = await getDb()
    .insert(file)
    .values({
      organizationId: acme,
      storageKey: 'key',
      originalName: 'a.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1,
    })
    .returning()
  await getDb()
    .insert(emailTemplateFile)
    .values({ organizationId: acme, fileId: saved!.id, position: 0 })
  await require()
  const key = { storageKey: 'key' }
  expect(await findFileForUser(cem, saved!.id)).toMatchObject(key)
  vi.setSystemTime(after(7))
  expect(await findFileForUser(cem, saved!.id)).toBeUndefined()
  expect(await findFileForUser(ada, saved!.id)).toMatchObject(key)
})
