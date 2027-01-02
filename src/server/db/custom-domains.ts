import { randomBytes } from 'node:crypto'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import {
  GRACE_DAYS,
  isHostname,
  readHostname,
  txtRecord,
} from '#/lib/custom-domain.ts'
import { usualCareersUrl } from '#/server/careers-url.ts'
import { addAuditEntry } from '#/server/db/audit.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { lockOrganization } from '#/server/db/managed-list.ts'
import { customDomain, member, organization, user } from '#/server/db/schema.ts'
import { getDnsDriver } from '#/server/drivers/dns/index.ts'
import { renderEmail } from '#/server/email-layout.ts'
import { getEnv } from '#/server/env.ts'
import { queueEmail } from '#/server/jobs/email.ts'
import { logError } from '#/server/log-error.ts'

// The domain of its own that a company claims for its careers page. As everywhere,
// `orgId` never comes from client input.

const takenText = 'Another company on HirePug already uses this domain.'

/** Required while the feature is on. */
const target = () => getEnv().CUSTOM_DOMAIN_CNAME_TARGET!

const isDomain = (orgId: string, id: string) =>
  and(eq(customDomain.id, id), eq(customDomain.organizationId, orgId))

/** Null when the feature is off. */
export async function getCustomDomain(orgId: string) {
  if (!getEnv().CUSTOM_DOMAINS_ENABLED) return null
  const [entry] = await getDb()
    .select({
      id: customDomain.id,
      hostname: customDomain.hostname,
      code: customDomain.code,
      status: customDomain.status,
      verifiedAt: customDomain.verifiedAt,
      lastCheckedAt: customDomain.lastCheckedAt,
      failingSince: customDomain.failingSince,
    })
    .from(customDomain)
    .where(eq(customDomain.organizationId, orgId))
  return { target: target(), entry: entry ?? null }
}

/** Returns what is wrong with the domain, if anything. */
export async function addCustomDomain(
  orgId: string,
  actorId: string,
  text: string,
): Promise<string | null> {
  const { APP_URL, CAREERS_URL } = getEnv()
  const result = readHostname(text, [
    new URL(APP_URL).hostname,
    ...(CAREERS_URL ? [new URL(CAREERS_URL).hostname] : []),
    target(),
  ])
  if ('problem' in result) return result.problem
  const { hostname } = result
  return getDb().transaction(async (tx) => {
    await lockOrganization(tx, orgId)
    const [current] = await tx
      .select({ hostname: customDomain.hostname })
      .from(customDomain)
      .where(eq(customDomain.organizationId, orgId))
    if (current) {
      return current.hostname === hostname
        ? null
        : `Your company already has ${current.hostname}. Remove it first.`
    }
    const isTaken = await tx.$count(
      customDomain,
      and(
        eq(customDomain.hostname, hostname),
        eq(customDomain.status, 'verified'),
      ),
    )
    if (isTaken) return takenText
    await tx.insert(customDomain).values({
      organizationId: orgId,
      hostname,
      code: randomBytes(16).toString('hex'),
    })
    await addAuditEntry(tx, orgId, actorId, 'domain_added', {
      domain: hostname,
    })
    return null
  })
}

/** Does nothing when a teammate was faster. */
export const removeCustomDomain = (
  orgId: string,
  actorId: string,
  id: string,
) =>
  getDb().transaction(async (tx) => {
    await lockOrganization(tx, orgId)
    const [removed] = await tx
      .delete(customDomain)
      .where(isDomain(orgId, id))
      .returning({ domain: customDomain.hostname })
    if (removed) {
      await addAuditEntry(tx, orgId, actorId, 'domain_removed', removed)
    }
  })

const withoutDot = (name: string) => name.toLowerCase().replace(/\.$/, '')

/** The company whose careers page is shown on this hostname. Only a verified one
 * has any, and none while the feature is off. */
export async function findDomainCompany(name: string) {
  const hostname = withoutDot(name)
  if (!getEnv().CUSTOM_DOMAINS_ENABLED || !isHostname(hostname)) return
  const [company] = await getDb()
    .select({ id: organization.id, slug: organization.slug })
    .from(customDomain)
    .innerJoin(organization, eq(organization.id, customDomain.organizationId))
    .where(
      and(
        eq(customDomain.hostname, hostname),
        eq(customDomain.status, 'verified'),
      ),
    )
  return company
}

/** The hostname that this company's careers page is at, if it has a verified one. */
export async function findCareersHostname(orgSlug: string) {
  if (!getEnv().CUSTOM_DOMAINS_ENABLED) return
  const [domain] = await getDb()
    .select({ hostname: customDomain.hostname })
    .from(customDomain)
    .innerJoin(organization, eq(organization.id, customDomain.organizationId))
    .where(
      and(eq(organization.slug, orgSlug), eq(customDomain.status, 'verified')),
    )
  return domain?.hostname
}

/**
 * The public address of a company's careers page. That of a job has its slug
 * after it. Every public link, canonical URL, sitemap and email uses this.
 */
export async function careersUrl(orgSlug: string): Promise<string> {
  const hostname = await findCareersHostname(orgSlug)
  return hostname ? `https://${hostname}` : usualCareersUrl(orgSlug)
}

/** What is wrong with the records of a domain. Throws when DNS cannot be asked. */
async function findProblems(hostname: string, code: string) {
  const txt = txtRecord(hostname, code)
  const dns = getDnsDriver()
  const [[alias], values] = await Promise.all([
    dns.cname(hostname),
    dns.txt(txt.name),
  ]).catch((error: unknown) => {
    logError('[domains] could not look up a domain:', error)
    throw new Error("We couldn't look up your DNS just now. Try again.")
  })
  const problems: string[] = []
  if (!alias) problems.push(`No CNAME record found for ${hostname}.`)
  else if (withoutDot(alias) !== target()) {
    problems.push(
      `The CNAME record of ${hostname} points at ${withoutDot(alias)}, not at ${target()}.`,
    )
  }
  if (!values.includes(txt.value)) {
    problems.push(
      `The TXT record at ${txt.name} is missing or has another value.`,
    )
  }
  return problems
}

/** The hour of the daily check, in UTC. */
export const CHECK_HOUR = 4

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

/** When the seventh daily check after the first failure is due. Not 7 times 24
 * hours later: a check that runs a little early would then need an eighth. */
const graceEnd = (since: Date) => {
  const first = CHECK_HOUR * HOUR
  return (
    (Math.floor((since.getTime() - first) / DAY) + GRACE_DAYS) * DAY + first
  )
}

const gone = () => new Error('This domain was removed in the meantime.')

/** Returns what is wrong, or nothing when the domain is verified now, and what it
 * leaves. `actorId` is empty for the daily check. */
export async function checkCustomDomain(
  orgId: string,
  actorId: string | null,
  id: string,
) {
  const [domain] = await getDb()
    .select({ hostname: customDomain.hostname, code: customDomain.code })
    .from(customDomain)
    .where(isDomain(orgId, id))
  if (!domain) throw gone()
  const { hostname, code } = domain
  // Before the transaction, which would make others wait for DNS.
  const problems = await findProblems(hostname, code)

  return getDb().transaction(async (tx) => {
    await lockOrganization(tx, orgId)
    // Also those of other companies, so that two cannot verify it at once.
    const claims = await tx
      .select()
      .from(customDomain)
      .where(eq(customDomain.hostname, hostname))
      .orderBy(asc(customDomain.id))
      .for('update')
    const claim = claims.find((row) => row.id === id)
    if (!claim) throw gone()
    const isTaken = claims.some(
      (row) => row.id !== id && row.status === 'verified',
    )
    if (isTaken) problems.splice(0, problems.length, takenText)

    const now = new Date()
    const save = async (values: Partial<typeof customDomain.$inferInsert>) => {
      const [left] = await tx
        .update(customDomain)
        .set({ lastCheckedAt: now, ...values })
        .where(eq(customDomain.id, id))
        .returning({
          status: customDomain.status,
          failingSince: customDomain.failingSince,
        })
      return { problems, ...left! }
    }
    const wasVerified = claim.status === 'verified'
    const since = claim.failingSince ?? now
    if (problems.length === 0) {
      const result = await save({
        status: 'verified',
        verifiedAt: claim.verifiedAt ?? now,
        failingSince: null,
      })
      if (!wasVerified) {
        await addAuditEntry(tx, orgId, actorId, 'domain_verified', {
          domain: hostname,
        })
      }
      return result
    }
    if (!wasVerified) return save({ status: 'failed' })
    if (now.getTime() < graceEnd(since)) return save({ failingSince: since })
    const result = await save({
      status: 'pending',
      verifiedAt: null,
      failingSince: null,
    })
    await addAuditEntry(tx, orgId, null, 'domain_lapsed', { domain: hostname })
    await tellManagers(tx, orgId, hostname)
    return result
  })
}

/** Tells the owners and admins that their domain is no longer verified. */
async function tellManagers(tx: Tx, orgId: string, hostname: string) {
  const people = await tx
    .select({
      email: user.email,
      company: organization.name,
      slug: organization.slug,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(
      and(
        eq(member.organizationId, orgId),
        inArray(member.role, ['owner', 'admin']),
      ),
    )
  for (const { email, company, slug } of people) {
    const body = `HirePug did not find the DNS records of ${hostname} for ${GRACE_DAYS} days, so this careers domain of ${company} is no longer verified. Links to ${hostname} no longer show your careers page, which is at ${usualCareersUrl(slug)} again.\n\nTo verify it again, check the records at your DNS provider, then press "Check" in HirePug.`
    await queueEmail(
      tx,
      { organizationId: orgId, body },
      {
        to: email,
        subject: `Your careers domain ${hostname} is no longer verified`,
        ...renderEmail({
          body,
          action: {
            label: 'Open the Careers page settings',
            url: `${getEnv().APP_URL}/settings/careers`,
          },
          footer: `You receive this because you are an owner or admin of ${company} in HirePug.`,
        }),
      },
    )
  }
}

// Each needs a connection to the database, and the web server has ten.
const AT_ONCE = 5

/** Runs once a day, for every company. */
export async function checkAllCustomDomains(): Promise<void> {
  const domains = await getDb()
    .select({ id: customDomain.id, orgId: customDomain.organizationId })
    .from(customDomain)
    // When a run was cut short, the next one begins where it stopped.
    .orderBy(sql`${customDomain.lastCheckedAt} nulls first`)
  for (let start = 0; start < domains.length; start += AT_ONCE) {
    await Promise.all(
      domains.slice(start, start + AT_ONCE).map(({ id, orgId }) =>
        checkCustomDomain(orgId, null, id).catch((error: unknown) =>
          // The others still get their turn. This one is checked tomorrow.
          logError('[domains] could not check a domain:', error),
        ),
      ),
    )
  }
}
