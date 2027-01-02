import { eq } from 'drizzle-orm'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { describeAudit } from '#/lib/audit.ts'
import { txtRecord } from '#/lib/custom-domain.ts'
import { listAuditLog } from '#/server/db/audit.ts'
import { getDb } from '#/server/db/client.ts'
import * as domains from '#/server/db/custom-domains.ts'
import { deleteOrganization } from '#/server/db/deletion.ts'
import {
  customDomain,
  emailMessage,
  member,
  organization,
  user,
} from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'
import { createEmailQueue } from '#/server/jobs/email.ts'
import { runtime } from '#/server/runtime.ts'
import { PgBoss } from 'pg-boss'

const host = 'jobs.acme.com'
const target = 'sites.hirepug.test'
const taken = 'Another company on HirePug already uses this domain.'
const noCname = `No CNAME record found for ${host}.`
const noTxt = `The TXT record at _hirepug.${host} is missing or has another value.`

/** What the fake DNS has. Without an entry, there is no such record. */
let cname: Record<string, string>
let txt: Record<string, string[]>
let isDown: boolean

vi.mock('#/server/drivers/dns/index.ts', () => ({
  getDnsDriver: () => ({
    cname: async (name: string) => {
      if (isDown) throw new Error('ESERVFAIL')
      return cname[name] ? [cname[name]] : []
    },
    txt: async (name: string) => {
      if (isDown) throw new Error('ESERVFAIL')
      return txt[name] ?? []
    },
  }),
}))

let boss: PgBoss
let orgA: string
let orgB: string
let ada: string
let bob: string

beforeAll(async () => {
  boss = new PgBoss(process.env.DATABASE_URL!)
  await boss.start()
  await createEmailQueue(boss)
  runtime.boss = boss
  return () => boss.stop()
})

beforeEach(async () => {
  Object.assign(getEnv(), {
    APP_URL: 'https://app.hirepug.test',
    CAREERS_URL: 'https://careers.hirepug.test',
    CUSTOM_DOMAINS_ENABLED: true,
    CUSTOM_DOMAIN_CNAME_TARGET: target,
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  cname = {}
  txt = {}
  isDown = false
  await getDb().delete(organization)
  await getDb().delete(user)
  const people = await getDb()
    .insert(user)
    .values(
      ['Ada', 'Bob', 'Adam', 'Mia'].map((name) => ({
        name,
        email: `${name.toLowerCase()}@x.com`,
      })),
    )
    .returning()
  const orgs = await getDb()
    .insert(organization)
    .values([
      { name: 'Acme', slug: 'acme' },
      { name: 'Other', slug: 'other' },
    ])
    .returning()
  const [a, b, admin, plain] = people.map(({ id }) => id)
  ada = a!
  bob = b!
  orgA = orgs[0]!.id
  orgB = orgs[1]!.id
  await getDb()
    .insert(member)
    .values([
      { organizationId: orgA, userId: ada, role: 'owner' },
      { organizationId: orgA, userId: admin!, role: 'admin' },
      { organizationId: orgA, userId: plain!, role: 'member' },
      { organizationId: orgB, userId: bob, role: 'owner' },
    ])
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const entryOf = async (orgId: string) =>
  (await domains.getCustomDomain(orgId))!.entry

/** Adds the domain, and returns it. */
async function add(orgId = orgA, actorId = ada, text = host) {
  expect(await domains.addCustomDomain(orgId, actorId, text)).toBeNull()
  return (await entryOf(orgId))!
}

/** Returns what is wrong. What a check says that it leaves is what is there. */
async function check(orgId: string, id: string) {
  const { problems, ...left } = await domains.checkCustomDomain(
    orgId,
    orgId === orgA ? ada : bob,
    id,
  )
  expect(await entryOf(orgId)).toMatchObject(left)
  return problems
}

/** Creates the right records of a company at the DNS provider. */
function createRecords({ hostname, code }: { hostname: string; code: string }) {
  cname[hostname] = target
  const { name, value } = txtRecord(hostname, code)
  txt[name] = ['v=something-else', value]
}

/** A time of day in UTC. Fixed, because it decides when the 7 days end. */
const at = (day: number, time: string) =>
  new Date(`2027-03-${String(day).padStart(2, '0')}T${time}Z`)

/** Moves the clock, and nothing that the database waits with. */
const setNow = (day: number, time: string) => {
  vi.useFakeTimers({ toFake: ['Date'], now: at(day, time) })
}

const auditOf = async (orgId: string) =>
  (await listAuditLog(orgId, { group: 'Careers domain' })).rows
    .map(
      ({ actor, type, data }) =>
        `${actor ?? 'HirePug'}: ${describeAudit(type, data)}`,
    )
    .reverse()

it('has nothing to show while the feature is off', async () => {
  await add()
  Object.assign(getEnv(), { CUSTOM_DOMAINS_ENABLED: false })
  expect(await domains.getCustomDomain(orgA)).toBeNull()
})

it('adds one domain, tidied, and refuses a second', async () => {
  const entry = await add(orgA, ada, 'https://Jobs.Acme.com/')
  expect(entry).toMatchObject({
    hostname: host,
    status: 'pending',
    lastCheckedAt: null,
  })
  // A second press, or a teammate with the same one.
  expect(await domains.addCustomDomain(orgA, ada, host)).toBeNull()
  expect(await domains.addCustomDomain(orgA, ada, 'work.acme.com')).toBe(
    `Your company already has ${host}. Remove it first.`,
  )
  expect(await entryOf(orgA)).toEqual(entry)
  expect(await auditOf(orgA)).toEqual([`Ada: Added the careers domain ${host}`])
})

it.each(['app.hirepug.test', 'careers.hirepug.test', target])(
  'refuses %s, which is of HirePug itself',
  async (text) => {
    expect(await domains.addCustomDomain(orgA, ada, text)).toBe(
      'This address belongs to HirePug itself.',
    )
    expect(await entryOf(orgA)).toBeNull()
  },
)

describe('the check', () => {
  it('verifies with the right records, whatever the letters and the last dot', async () => {
    const entry = await add()
    createRecords(entry)
    cname[host] = 'Sites.HirePug.Test.'
    expect(await check(orgA, entry.id)).toEqual([])
    const verified = await entryOf(orgA)
    expect(verified).toMatchObject({ status: 'verified', code: entry.code })
    expect(verified!.verifiedAt).toBeInstanceOf(Date)

    // Again, and nothing is new.
    expect(await check(orgA, entry.id)).toEqual([])
    expect((await entryOf(orgA))!.verifiedAt).toEqual(verified!.verifiedAt)
    expect(await auditOf(orgA)).toEqual([
      `Ada: Added the careers domain ${host}`,
      `Ada: Verified the careers domain ${host}`,
    ])
  })

  it('says what is wrong with each record', async () => {
    const entry = await add()
    const failsWith = async (...problems: string[]) => {
      expect(await check(orgA, entry.id)).toEqual(problems)
      expect(await entryOf(orgA)).toMatchObject({
        status: 'failed',
        verifiedAt: null,
        lastCheckedAt: expect.any(Date),
      })
    }
    await failsWith(noCname, noTxt)
    createRecords(entry)
    delete cname[host]
    await failsWith(noCname)
    cname[host] = 'x.example.net'
    await failsWith(
      `The CNAME record of ${host} points at x.example.net, not at ${target}.`,
    )
    createRecords({ ...entry, code: 'of-another-company' })
    await failsWith(noTxt)
  })

  it('changes nothing when DNS does not answer', async () => {
    const entry = await add()
    isDown = true
    await expect(check(orgA, entry.id)).rejects.toThrow(
      "We couldn't look up your DNS just now. Try again.",
    )
    expect(await entryOf(orgA)).toEqual(entry)

    isDown = false
    createRecords(entry)
    await check(orgA, entry.id)
    const verified = await entryOf(orgA)
    isDown = true
    await expect(check(orgA, entry.id)).rejects.toThrow("We couldn't look up")
    expect(await entryOf(orgA)).toEqual(verified)
  })
})

describe('the company of a hostname', () => {
  const shown = async (name = host) =>
    (await domains.findDomainCompany(name))?.slug

  it('is there only while the domain is verified', async () => {
    const entry = await add()
    expect(await shown()).toBeUndefined()
    await check(orgA, entry.id)
    expect((await entryOf(orgA))!.status).toBe('failed')
    expect(await shown()).toBeUndefined()

    createRecords(entry)
    await check(orgA, entry.id)
    expect(await domains.findDomainCompany(host)).toEqual({
      id: orgA,
      slug: 'acme',
    })
    for (const name of ['JOBS.Acme.com', 'jobs.acme.com.']) {
      expect(await shown(name)).toBe('acme')
    }
    for (const name of ['', 'acme.com', 'x.jobs.acme.com', 'jobs.acme.com\0']) {
      expect(await shown(name)).toBeUndefined()
    }
    getEnv().CUSTOM_DOMAINS_ENABLED = false
    expect(await shown()).toBeUndefined()
    getEnv().CUSTOM_DOMAINS_ENABLED = true

    await domains.removeCustomDomain(orgA, ada, entry.id)
    expect(await shown()).toBeUndefined()
  })

  it('stays during the 7 days without records, and goes after them', async () => {
    const usual = 'https://careers.hirepug.test/acme'
    const entry = await add()
    expect(await domains.careersUrl('acme')).toBe(usual)
    createRecords(entry)
    await check(orgA, entry.id)
    cname = {}
    setNow(1, '15:30:00')
    await check(orgA, entry.id)
    setNow(7, '15:30:00')
    await check(orgA, entry.id)
    expect(await shown()).toBe('acme')
    expect(await domains.careersUrl('acme')).toBe(`https://${host}`)
    setNow(8, '15:30:00')
    await check(orgA, entry.id)
    expect(await shown()).toBeUndefined()
    expect(await domains.careersUrl('acme')).toBe(usual)
  })

  it('goes with its company', async () => {
    const entry = await add()
    createRecords(entry)
    await check(orgA, entry.id)
    await getDb().delete(organization).where(eq(organization.id, orgA))
    expect(await shown()).toBeUndefined()
  })
})

it('is in the links of its own company, and only while the feature is on', async () => {
  const entry = await add()
  createRecords(entry)
  await check(orgA, entry.id)
  // The same hostname, not verified.
  await getDb()
    .insert(customDomain)
    .values({ organizationId: orgB, hostname: host, code: 'b' })
  expect(await domains.careersUrl('acme')).toBe(`https://${host}`)
  expect(await domains.careersUrl('other')).toBe(
    'https://careers.hirepug.test/other',
  )
  Object.assign(getEnv(), {
    CAREERS_URL: undefined,
    CUSTOM_DOMAINS_ENABLED: false,
  })
  expect(await domains.careersUrl('acme')).toBe(
    'https://app.hirepug.test/jobs/acme',
  )
  getEnv().CUSTOM_DOMAINS_ENABLED = true
  await domains.removeCustomDomain(orgA, ada, entry.id)
  expect(await domains.careersUrl('acme')).toBe(
    'https://app.hirepug.test/jobs/acme',
  )
})

describe('two companies with one hostname', () => {
  it('both can add it, and only one can have it verified', async () => {
    const a = await add()
    const b = await add(orgB, bob)
    expect(b.code).not.toBe(a.code)
    createRecords(b)
    expect(await check(orgA, a.id)).toEqual([noTxt])
    expect(await check(orgB, b.id)).toEqual([])

    // Also with the right code of its own.
    createRecords(a)
    expect(await check(orgA, a.id)).toEqual([taken])
    expect((await entryOf(orgA))!.status).toBe('failed')
    await domains.removeCustomDomain(orgA, ada, a.id)
    expect(await domains.addCustomDomain(orgA, ada, host)).toBe(taken)

    await domains.removeCustomDomain(orgB, bob, b.id)
    const again = await add()
    createRecords(again)
    expect(await check(orgA, again.id)).toEqual([])
  })

  it('only one gets it when both check at the same moment', async () => {
    const a = await add()
    const b = await add(orgB, bob)
    createRecords(a)
    txt[`_hirepug.${host}`]!.push(txtRecord(host, b.code).value)
    const results = await Promise.all([check(orgA, a.id), check(orgB, b.id)])
    expect(results).toContainEqual([])
    expect(results).toContainEqual([taken])
  })

  it('neither sees, checks or removes the domain of the other', async () => {
    const entry = await add()
    createRecords(entry)
    expect(await entryOf(orgB)).toBeNull()
    await expect(check(orgB, entry.id)).rejects.toThrow('removed')
    await domains.removeCustomDomain(orgB, bob, entry.id)
    expect(await entryOf(orgA)).toEqual(entry)
    expect(await auditOf(orgB)).toEqual([])
  })
})

it('gives a new code after removing, and logs both', async () => {
  const entry = await add()
  await domains.removeCustomDomain(orgA, ada, entry.id)
  // A teammate with the same page open.
  await domains.removeCustomDomain(orgA, ada, entry.id)
  expect(await entryOf(orgA)).toBeNull()
  expect((await add()).code).not.toBe(entry.code)
  expect(await auditOf(orgA)).toEqual([
    `Ada: Added the careers domain ${host}`,
    `Ada: Removed the careers domain ${host}`,
    `Ada: Added the careers domain ${host}`,
  ])
})

it('goes with its company', async () => {
  await add()
  await deleteOrganization(orgA, 'Acme')
  expect(await getDb().select().from(customDomain)).toEqual([])
})

describe('the daily check', () => {
  const emails = () =>
    getDb()
      .select({
        to: emailMessage.to,
        subject: emailMessage.subject,
        body: emailMessage.body,
      })
      .from(emailMessage)
      .where(eq(emailMessage.organizationId, orgA))
      .orderBy(emailMessage.to)

  /** A verified domain whose records are gone. */
  async function loseRecords() {
    const entry = await add()
    createRecords(entry)
    await check(orgA, entry.id)
    cname = {}
    return entry
  }

  it('verifies a domain whose records are right by now', async () => {
    const entry = await add()
    const other = await add(orgB, bob, 'work.other.com')
    await domains.checkAllCustomDomains()
    expect((await entryOf(orgA))!.status).toBe('failed')
    createRecords(entry)
    createRecords(other)
    await domains.checkAllCustomDomains()
    expect((await entryOf(orgA))!.status).toBe('verified')
    expect((await entryOf(orgB))!.status).toBe('verified')
    expect(await auditOf(orgA)).toEqual([
      `Ada: Added the careers domain ${host}`,
      `HirePug: Verified the careers domain ${host}`,
    ])
  })

  it('takes a domain back at the seventh daily check after the first failure, and tells owners and admins once', async () => {
    await loseRecords()
    setNow(1, '04:00:09')
    await domains.checkAllCustomDomains()
    for (const day of [2, 7]) {
      setNow(day, '04:00:09')
      await domains.checkAllCustomDomains()
      expect(await entryOf(orgA)).toMatchObject({
        status: 'verified',
        failingSince: at(1, '04:00:09'),
      })
    }
    expect(await emails()).toEqual([])

    // A little earlier in the day than the first.
    setNow(8, '04:00:02')
    await domains.checkAllCustomDomains()
    expect(await entryOf(orgA)).toMatchObject({
      status: 'pending',
      verifiedAt: null,
      failingSince: null,
    })
    setNow(9, '04:00:02')
    await domains.checkAllCustomDomains()
    const subject = `Your careers domain ${host} is no longer verified`
    const body = expect.stringContaining(
      `so this careers domain of Acme is no longer verified. Links to ${host} no longer show your careers page, which is at https://careers.hirepug.test/acme again.\n`,
    )
    expect(await emails()).toEqual([
      { to: 'ada@x.com', subject, body },
      { to: 'adam@x.com', subject, body },
    ])
    expect((await auditOf(orgA)).slice(2)).toEqual([
      `HirePug: The careers domain ${host} is no longer verified`,
    ])
    // Free for the other company.
    await add(orgB, bob)
  })

  it.each([
    { found: '15:30:00', last: 8 },
    // The daily check of the same day is the first after it.
    { found: '03:00:00', last: 7 },
  ])(
    'counts seven daily checks after a failure found by hand at $found',
    async ({ found, last }) => {
      const entry = await loseRecords()
      const status = async () => (await entryOf(orgA))!.status
      setNow(1, found)
      await check(orgA, entry.id)
      setNow(last - 1, '04:00:05')
      await domains.checkAllCustomDomains()
      expect(await status()).toBe('verified')
      setNow(last, '03:59:59')
      await check(orgA, entry.id)
      expect(await status()).toBe('verified')
      setNow(last, '04:00:01')
      // When DNS does not answer, the next check decides, also one by hand.
      isDown = true
      await domains.checkAllCustomDomains()
      expect(await status()).toBe('verified')
      isDown = false
      await (found === '15:30:00'
        ? domains.checkAllCustomDomains()
        : check(orgA, entry.id))
      expect(await status()).toBe('pending')
    },
  )

  it('counts the 7 days again after a pass', async () => {
    const entry = await loseRecords()
    setNow(1, '04:00:05')
    // By hand, it does the same.
    expect(await check(orgA, entry.id)).toEqual([noCname])
    expect((await entryOf(orgA))!.status).toBe('verified')
    createRecords(entry)
    setNow(5, '04:00:05')
    await domains.checkAllCustomDomains()
    expect((await entryOf(orgA))!.failingSince).toBeNull()
    cname = {}
    for (const day of [6, 12]) {
      setNow(day, '04:00:05')
      await domains.checkAllCustomDomains()
      expect((await entryOf(orgA))!.status).toBe('verified')
    }
  })

  it('goes on with the others after a failure', async () => {
    await add()
    const other = await add(orgB, bob, 'work.other.com')
    createRecords(other)
    txt[`_hirepug.${host}`] = new Proxy([], {
      get: () => {
        throw new Error('broken')
      },
    })
    await domains.checkAllCustomDomains()
    expect((await entryOf(orgB))!.status).toBe('verified')
  })
})
