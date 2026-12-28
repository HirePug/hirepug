import { randomBytes, randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNotNull, ne, sql } from 'drizzle-orm'
import {
  defaultTemplates,
  fillTemplate,
  firstName,
  senderRefused,
  templateSchema,
} from '#/lib/email-templates.ts'
import type {
  NotificationSetting,
  TemplateKind,
  TemplateValues,
} from '#/lib/email-templates.ts'
import { countEmails } from '#/server/db/billing.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import {
  checkApplication,
  listSenders,
  memberHearsOfApplications,
} from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { isMember } from '#/server/db/organizations.ts'
import {
  application,
  candidate,
  emailMessage,
  emailTemplate,
  job,
  member,
  organization,
  user,
} from '#/server/db/schema.ts'
import type { EmailMessage } from '#/server/drivers/email/index.ts'
import { renderEmail } from '#/server/email-layout.ts'
import type { EmailAction } from '#/server/email-layout.ts'
import { getEnv } from '#/server/env.ts'
import { queueEmail, sendEmail } from '#/server/jobs/email.ts'
import { logError } from '#/server/log-error.ts'

// Data access for email templates and settings, and the emails about
// applications. As everywhere, `orgId` never comes from client input.

/** The templates of an organization. The first call adds the default ones. */
export function listTemplates(orgId: string, db: Tx | null = null) {
  const run = async (tx: Tx) => {
    const select = () =>
      tx
        .select({
          id: emailTemplate.id,
          kind: emailTemplate.kind,
          name: emailTemplate.name,
          subject: emailTemplate.subject,
          body: emailTemplate.body,
        })
        .from(emailTemplate)
        .where(eq(emailTemplate.organizationId, orgId))
        .orderBy(asc(emailTemplate.createdAt), asc(emailTemplate.name))
    const existing = await select()
    if (existing.length > 0) return existing

    // Two first calls at once must not add them twice.
    await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, orgId))
      .for('no key update')
    if ((await select()).length === 0) {
      await tx
        .insert(emailTemplate)
        .values(
          defaultTemplates.map((row) => ({ ...row, organizationId: orgId })),
        )
    }
    return select()
  }
  return db ? run(db) : getDb().transaction(run)
}

const findTemplate = async (tx: Tx, orgId: string, kind: TemplateKind) =>
  (await listTemplates(orgId, tx)).find((row) => row.kind === kind)!

const isTemplate = (orgId: string, templateId: string) =>
  and(eq(emailTemplate.id, templateId), eq(emailTemplate.organizationId, orgId))

/** The text that a job sends to whoever applies, if not the standard one. */
export async function findConfirmation(tx: Tx, orgId: string, jobId: string) {
  const [row] = await tx
    .select({ subject: emailTemplate.subject, body: emailTemplate.body })
    .from(job)
    .innerJoin(emailTemplate, eq(emailTemplate.id, job.confirmationTemplateId))
    .where(and(eq(job.id, jobId), eq(job.organizationId, orgId)))
  return row
}

/** Fails for a template that cannot be the confirmation email of a job. It then
 * stays as it is until the transaction ends. */
export async function lockConfirmationForUse(
  tx: Tx,
  orgId: string,
  templateId: string,
) {
  const [row] = await tx
    .select({ id: emailTemplate.id })
    .from(emailTemplate)
    .where(
      and(
        isTemplate(orgId, templateId),
        eq(emailTemplate.kind, 'custom'),
        ne(emailTemplate.subject, ''),
        ne(emailTemplate.body, ''),
      ),
    )
    .for('share')
  if (!row) {
    throw new Error(
      'This template cannot be used any more. Choose another one.',
    )
  }
}

/** Which jobs send a template to whoever applies, as a sentence. Undefined if
 * none does. Lock the template first. */
async function confirmationUse(tx: Tx, templateId: string) {
  const jobs = await tx
    .select({ title: job.title })
    .from(job)
    .where(eq(job.confirmationTemplateId, templateId))
  if (jobs.length === 0) return undefined
  return jobs.length === 1
    ? `${jobs[0]!.title} uses this as its confirmation email.`
    : `${jobs.length} jobs use this as their confirmation email.`
}

/** Updates a template, or adds one when there is no id. */
export async function saveTemplate(
  orgId: string,
  templateId: string | undefined,
  input: unknown,
) {
  if (!templateId) {
    await getDb()
      .insert(emailTemplate)
      .values({
        ...templateSchema('custom').parse(input),
        kind: 'custom',
        organizationId: orgId,
      })
    return
  }
  await getDb().transaction(async (tx) => {
    const [current] = await tx
      .select({ kind: emailTemplate.kind })
      .from(emailTemplate)
      .where(isTemplate(orgId, templateId))
      .for('no key update')
    if (!current) throw new Error('This template does not exist.')
    const template = templateSchema(current.kind).parse(input)
    const use =
      !(template.subject && template.body) &&
      (await confirmationUse(tx, templateId))
    if (use) throw new Error(`${use} It needs a subject and a message.`)
    await tx
      .update(emailTemplate)
      .set(template)
      .where(isTemplate(orgId, templateId))
  })
}

/** Deletes a template, except for those that HirePug or a job uses by itself. */
export async function deleteTemplate(orgId: string, templateId: string) {
  await getDb().transaction(async (tx) => {
    const isCustom = and(
      isTemplate(orgId, templateId),
      eq(emailTemplate.kind, 'custom'),
    )
    const rows = await tx
      .select({ id: emailTemplate.id })
      .from(emailTemplate)
      .where(isCustom)
      .for('update')
    if (rows.length === 0) throw new Error('This template cannot be deleted.')
    const use = await confirmationUse(tx, templateId)
    if (use) throw new Error(`${use} Choose another one there first.`)
    await tx.delete(emailTemplate).where(isCustom)
  })
}

export async function findSignature(userId: string) {
  const [row] = await getDb()
    .select({ signature: user.emailSignature })
    .from(user)
    .where(eq(user.id, userId))
  return row?.signature ?? ''
}

export async function saveSignature(userId: string, emailSignature: string) {
  await getDb().update(user).set({ emailSignature }).where(eq(user.id, userId))
}

/**
 * Whose details fill in templates in previews and tests: the newest applicant,
 * or a made-up one before the first.
 */
export async function findTemplateSample(orgId: string) {
  const [row] = await getDb()
    .select({ fullName: candidate.fullName, jobTitle: job.title })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(job, eq(job.id, application.jobId))
    .where(eq(application.organizationId, orgId))
    .orderBy(desc(application.createdAt))
    .limit(1)
  const [org] = await getDb()
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, orgId))
  const { fullName, jobTitle } = row ?? {
    fullName: 'Ada Lovelace',
    jobTitle: 'Engineer',
  }
  return {
    fullName,
    values: {
      candidate_first_name: firstName(fullName),
      candidate_full_name: fullName,
      job_title: jobTitle,
      company_name: org!.name,
    } satisfies TemplateValues,
  }
}

/** Sends a template, filled in as for the sample candidate, to a teammate. */
export async function sendTemplateTest(
  orgId: string,
  to: string,
  text: { subject: string; body: string },
) {
  const { fullName, values } = await findTemplateSample(orgId)
  await sendEmail({
    to,
    subject: `Test: ${fillTemplate(text.subject, values)}`.replace(/\s+/g, ' '),
    ...renderEmail({
      body: fillTemplate(text.body, values),
      footer: `A test of a template at ${values.company_name}, with the details of ${fullName}. Nobody else got it.`,
    }),
  })
}

export async function findNotificationSetting(orgId: string, userId: string) {
  const [row] = await getDb()
    .select({ setting: member.applicationEmails })
    .from(member)
    .where(isMember(orgId, userId))
  return row?.setting ?? 'immediate'
}

export function saveNotificationSetting(
  orgId: string,
  userId: string,
  setting: NotificationSetting,
) {
  return getDb().transaction(async (tx) => {
    const [current] = await tx
      .select({ id: member.id, setting: member.applicationEmails })
      .from(member)
      .where(isMember(orgId, userId))
      .for('no key update')
    if (!current || current.setting === setting) return
    // The applications that wait for the next daily email would be lost.
    if (setting === 'immediate') await sendDailyEmail(tx, current.id)
    await tx
      .update(member)
      // The daily email starts with applications from now on.
      .set({ applicationEmails: setting, digestedAt: sql`now()` })
      .where(eq(member.id, current.id))
  })
}

export const applicationUrl = (applicationId: string) =>
  `${getEnv().APP_URL}/dashboard/applications/${applicationId}`

/** Lets HirePug tell which application an answer to an email belongs to, and
 * continues the thread of the emails before it. */
async function replyHeaders(tx: Tx, applicationId: string, domain: string) {
  // Other emails about this application wait for the lock of `emailCandidates`,
  // so that they get the same token and find this one.
  const token = randomBytes(16).toString('hex')
  const [row] = await tx
    .update(application)
    .set({ replyToken: sql`coalesce(${application.replyToken}, ${token})` })
    .where(eq(application.id, applicationId))
    .returning({ token: application.replyToken })
  const earlier = await tx
    .select({ id: emailMessage.messageId })
    .from(emailMessage)
    .where(
      and(
        eq(emailMessage.applicationId, applicationId),
        eq(emailMessage.toCandidate, true),
        isNotNull(emailMessage.messageId),
        inArray(emailMessage.status, ['queued', 'sent']),
      ),
    )
    .orderBy(desc(emailMessage.createdAt))
    .limit(10)
  const references = earlier.flatMap(({ id }) => id ?? []).reverse()
  return {
    replyTo: `reply+${row!.token}@${domain}`,
    messageId: `<${randomUUID()}@${domain}>`,
    ...(references.length > 0 && { inReplyTo: references.at(-1), references }),
  }
}

/**
 * Emails the candidates of one or more applications. Fills in the placeholders
 * for each of them. Leaves out the sample job, the only one with sample
 * candidates. Returns how many emails there are. On HirePug Cloud it fails when
 * they are more than the company can still send today, and nothing in the
 * transaction may be kept then.
 */
export async function emailCandidates(
  tx: Tx,
  orgId: string,
  applicationIds: string[],
  text: { subject: string; body: string } | TemplateKind,
  {
    senderId,
    sendAs = senderId,
    signed,
    prefix = '',
    details,
    action,
    footer,
    interviewId,
    attach,
    dailyLimit,
  }: {
    /** The team member who sends it. */
    senderId?: string
    /** Whose name it carries, if not theirs. The caller checks that it may. This
     * person gets the answers if no INBOUND_DOMAIN is set. */
    sendAs?: string
    /** Adds the signature of the person whose name it carries. */
    signed?: boolean
    /** Added in front of the subject. */
    prefix?: string
    /** Added below the text. */
    details?: string
    action?: EmailAction
    footer?: string
    interviewId?: string
    attach?: (to: { name: string; email: string }) => EmailMessage['calendar']
    /** Without this, the emails count toward the daily limit and are refused
     * above it. */
    dailyLimit?: 'counts, but is never refused' | 'does not count'
  },
) {
  const template =
    typeof text === 'string' ? await findTemplate(tx, orgId, text) : text
  const [sender] = sendAs
    ? await tx
        .select({
          name: user.name,
          email: user.email,
          signature: user.emailSignature,
        })
        .from(user)
        .where(eq(user.id, sendAs))
    : []
  // Everyone locks these in the same order, and only then the count: whoever
  // rejects or deletes someone has the lock on them already.
  await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, orgId))
    .for('key share')
  const locked = await tx
    .select({ id: application.id })
    .from(application)
    .where(
      and(
        eq(application.organizationId, orgId),
        inArray(application.id, applicationIds),
      ),
    )
    .orderBy(asc(application.id))
    .for('no key update')
  // Deleted since the caller found it.
  if (locked.length < applicationIds.length) {
    throw new Error('This application does not exist.')
  }
  const rows = await tx
    .select({
      applicationId: application.id,
      name: candidate.fullName,
      email: candidate.email,
      jobTitle: job.title,
      company: organization.name,
    })
    .from(application)
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(job, eq(job.id, application.jobId))
    .innerJoin(organization, eq(organization.id, application.organizationId))
    .where(
      and(
        eq(application.organizationId, orgId),
        inArray(application.id, applicationIds),
        eq(job.isSample, false),
      ),
    )

  if (dailyLimit !== 'does not count') {
    await countEmails(tx, orgId, rows.length, {
      neverRefuse: dailyLimit === 'counts, but is never refused',
    })
  }

  const domain = getEnv().INBOUND_DOMAIN
  for (const { applicationId, name, email, jobTitle, company } of rows) {
    const fill = (value: string) =>
      fillTemplate(value, {
        candidate_first_name: firstName(name),
        candidate_full_name: name,
        job_title: jobTitle,
        company_name: company,
      })
    const body = [fill(template.body), signed && sender?.signature, details]
      .filter(Boolean)
      .join('\n\n')
    await queueEmail(
      tx,
      {
        organizationId: orgId,
        applicationId,
        interviewId,
        sentBy: senderId,
        sendAs: sendAs === senderId ? undefined : sendAs,
        toCandidate: true,
        body,
      },
      {
        to: email,
        // Line breaks are not allowed there.
        subject: (prefix + fill(template.subject)).replace(/\s+/g, ' '),
        ...renderEmail({
          body,
          action,
          footer: footer ?? `Sent by the hiring team of ${company}.`,
        }),
        fromName: sender?.name,
        ...(domain
          ? await replyHeaders(tx, applicationId, domain)
          : { replyTo: sender?.email }),
        calendar: attach?.({ name, email }),
      },
    )
  }
  return rows.length
}

export const sendCandidateEmail = (
  viewer: Viewer,
  applicationId: string,
  text: { subject: string; body: string },
  sendAs = viewer.userId,
) =>
  getDb().transaction(async (tx) => {
    const jobId = await checkApplication(
      tx,
      viewer,
      applicationId,
      'workWithCandidates',
    )
    if (sendAs !== viewer.userId) {
      const senders = await listSenders(viewer, jobId, tx)
      if (!senders.some(({ id }) => id === sendAs)) {
        throw new Error(senderRefused)
      }
    }
    const sent = await emailCandidates(
      tx,
      viewer.orgId,
      [applicationId],
      text,
      { senderId: viewer.userId, sendAs, signed: true },
    )
    if (sent === 0) throw new Error('Sample candidates never get emails.')
  })

/** Emails teammates about one application. */
export async function emailTeam(
  tx: Tx,
  orgId: string,
  applicationId: string,
  people: { name: string; email: string }[],
  content: {
    subject: string
    body: string
    sentBy?: string
    interviewId?: string
    noteId?: string
    /** Where the button leads, if not to the application. */
    url?: string
  },
  attach?: (to: { name: string; email: string }) => EmailMessage['calendar'],
) {
  const { subject, body, sentBy, interviewId, noteId } = content
  const [org] = await tx
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, orgId))
  for (const person of people) {
    await queueEmail(
      tx,
      {
        organizationId: orgId,
        applicationId,
        interviewId,
        noteId,
        sentBy,
        body,
      },
      {
        to: person.email,
        subject: subject.replace(/\s+/g, ' '),
        ...renderEmail({
          body,
          action: {
            label: 'View application',
            url: content.url ?? applicationUrl(applicationId),
          },
          footer: `You receive this because you are on the ${org!.name} team.`,
        }),
        calendar: attach?.(person),
      },
    )
  }
}

/**
 * Sends everyone who chose it one email with the applications since the last
 * one. Nobody gets an email about a day without applications.
 */
export async function sendDailyEmails() {
  const members = await getDb()
    .select({ id: member.id })
    .from(member)
    .where(eq(member.applicationEmails, 'daily'))
  for (const { id } of members) {
    try {
      await getDb().transaction((tx) => sendDailyEmail(tx, id))
    } catch (error) {
      // The others still get theirs. This one is caught up tomorrow.
      logError('[email] could not queue a daily email:', error)
    }
  }
}

async function sendDailyEmail(tx: Tx, memberId: string) {
  const [person] = await tx
    .select({
      orgId: member.organizationId,
      email: user.email,
      company: organization.name,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.id, memberId), eq(member.applicationEmails, 'daily')))
    // So that two runs cannot send the same email.
    .for('no key update', { of: member })
  if (!person) return

  // shortcut: an application that is being saved at this very moment is left
  // out. Keep a list of what was sent if that ever matters.
  const rows = await tx
    .select({ name: candidate.fullName, title: job.title })
    .from(application)
    .innerJoin(member, eq(member.organizationId, application.organizationId))
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(job, eq(job.id, application.jobId))
    .where(
      and(
        eq(member.id, memberId),
        memberHearsOfApplications(application.jobId),
        // As with emails at once, not people the team added itself.
        eq(application.origin, 'applied'),
        sql`${application.createdAt} > ${member.digestedAt}`,
      ),
    )
    .orderBy(asc(job.title), asc(application.createdAt))
  // Also without any, or someone who gets on a job would get its old ones.
  await tx
    .update(member)
    .set({ digestedAt: sql`now()` })
    .where(eq(member.id, memberId))
  if (rows.length === 0) return

  const count =
    rows.length === 1 ? '1 new application' : `${rows.length} new applications`
  await queueEmail(
    tx,
    // Without the list: it would keep the names of deleted candidates.
    { organizationId: person.orgId, body: count },
    {
      to: person.email,
      subject: `${count} at ${person.company}`,
      ...renderEmail({
        body: rows.map(({ name, title }) => `${name}, ${title}`).join('\n'),
        action: {
          label: 'View candidates',
          url: `${getEnv().APP_URL}/dashboard/candidates`,
        },
        footer: `You receive this once a day because you are on the ${person.company} team. You can change this in HirePug under "Email notifications".`,
      }),
    },
  )
}
