import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  lte,
  max,
  ne,
  sql,
} from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { Attachment } from '#/lib/application.ts'
import { bulkSavedBeforeText, savedBeforeText } from '#/lib/email-limit.ts'
import type { AutomaticEmails } from '#/lib/email-limit.ts'
import {
  defaultTemplates,
  fillTemplate,
  firstName,
  safeFullName,
  sendAtProblem,
  senderRefused,
  templateSchema,
} from '#/lib/email-templates.ts'
import type {
  NotificationSettings,
  TemplateKind,
  TemplateValues,
} from '#/lib/email-templates.ts'
import { CALENDAR_FILE } from '#/server/calendar.ts'
import {
  countEmails,
  getBilling,
  limitDay,
  uncountEmails,
} from '#/server/db/billing.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { deleteUnusedFiles, findAttached } from '#/server/db/files.ts'
import type { Attached } from '#/server/db/files.ts'
import {
  checkApplication,
  listSenders,
  memberHearsOfApplications,
} from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { isMember } from '#/server/db/organizations.ts'
import {
  activity,
  application,
  applicationTable,
  candidate,
  emailAttachment,
  emailMessage,
  emailRequest,
  emailTemplate,
  emailTemplateFile,
  file,
  job,
  member,
  organization,
  stage,
  stageAutomation,
  user,
} from '#/server/db/schema.ts'
import { senderName } from '#/server/drivers/email/from.ts'
import type { EmailMessage } from '#/server/drivers/email/index.ts'
import { renderEmail } from '#/server/email-layout.ts'
import type { EmailAction } from '#/server/email-layout.ts'
import { getEnv } from '#/server/env.ts'
import {
  hasAttemptLeft,
  queueEmail,
  recordUnsentEmail,
  scheduleEmail,
  sendEmail,
} from '#/server/jobs/email.ts'
import { logError } from '#/server/log-error.ts'

// Data access for email templates and settings, and the emails about
// applications. As everywhere, `orgId` never comes from client input.

/** For queries with `email_template`: its files, in their order. */
const templateFiles = (tx: Tx) =>
  sql<Omit<Attachment, 'file'>[]>`${tx
    .select({
      list: sql`coalesce(json_agg(json_build_object('id', ${file.id}, 'name', ${file.originalName}, 'size', ${file.sizeBytes}) order by ${emailTemplateFile.position}), '[]')`,
    })
    .from(emailTemplateFile)
    .innerJoin(file, eq(file.id, emailTemplateFile.fileId))
    .where(eq(emailTemplateFile.templateId, emailTemplate.id))}`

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
          files: templateFiles(tx),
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

/** The text and the files that a job sends to whoever applies, if not the standard one. */
export async function findConfirmation(tx: Tx, orgId: string, jobId: string) {
  const [row] = await tx
    .select({
      subject: emailTemplate.subject,
      body: emailTemplate.body,
      files: templateFiles(tx),
    })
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

/** Leaves a template without its files. For a day they can still be sent and
 * downloaded, see `deleteLeftoverFiles`. */
const releaseFiles = (tx: Tx, templateId: string) =>
  tx
    .update(emailTemplateFile)
    .set({ templateId: null })
    .where(eq(emailTemplateFile.templateId, templateId))

/** Gives a template exactly these files. */
async function setTemplateFiles(
  tx: Tx,
  orgId: string,
  templateId: string,
  attached: Attached[],
) {
  const files = await findAttached(tx, orgId, attached)
  await releaseFiles(tx, templateId)
  if (files.length === 0) return
  await tx.insert(emailTemplateFile).values(
    files.map(({ id }, position) => ({
      organizationId: orgId,
      templateId,
      fileId: id,
      position,
    })),
  )
}

/** Updates a template, or adds one when there is no id. */
export async function saveTemplate(
  orgId: string,
  templateId: string | undefined,
  input: unknown,
  files: Attached[] = [],
) {
  if (!templateId) {
    await getDb().transaction(async (tx) => {
      const [added] = await tx
        .insert(emailTemplate)
        .values({
          ...templateSchema('custom').parse(input),
          kind: 'custom',
          organizationId: orgId,
        })
        .returning({ id: emailTemplate.id })
      await setTemplateFiles(tx, orgId, added!.id, files)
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
    await setTemplateFiles(tx, orgId, templateId, files)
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
    await releaseFiles(tx, templateId)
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
  text: { subject: string; body: string; files?: Attached[] },
) {
  const { fullName, values } = await findTemplateSample(orgId)
  const files = await getDb().transaction((tx) =>
    findAttached(tx, orgId, text.files ?? []),
  )
  await sendEmail({
    to,
    subject: `Test: ${fillTemplate(text.subject, values)}`.replace(/\s+/g, ' '),
    ...renderEmail({
      body: fillTemplate(text.body, values),
      footer: `A test of a template at ${values.company_name}, with the details of ${fullName}. Nobody else got it.`,
    }),
    ...(files.length > 0 && { fileIds: files.map(({ id }) => id) }),
  })
}

export async function findNotificationSettings(
  orgId: string,
  userId: string,
): Promise<NotificationSettings> {
  const [row] = await getDb()
    .select({
      applicationsInApp: member.applicationsInApp,
      applicationEmails: member.applicationEmails,
      answersInApp: member.answersInApp,
      answerEmails: member.answerEmails,
      mentionsInApp: member.mentionsInApp,
      mentionEmails: member.mentionEmails,
      rsvpsInApp: member.rsvpsInApp,
      rsvpEmails: member.rsvpEmails,
    })
    .from(member)
    .where(isMember(orgId, userId))
  if (!row) throw new Error('You are not in this organization any more.')
  return row
}

export function saveNotificationSettings(
  orgId: string,
  userId: string,
  change: Partial<NotificationSettings>,
) {
  return getDb().transaction(async (tx) => {
    const [current] = await tx
      .select({ id: member.id, emails: member.applicationEmails })
      .from(member)
      .where(isMember(orgId, userId))
      .for('no key update')
    if (!current) return
    const { applicationEmails = current.emails } = change
    const isOther = applicationEmails !== current.emails
    // The applications that wait for the next daily email would be lost.
    if (isOther && applicationEmails === 'immediate')
      await sendDailyEmail(tx, current.id)
    await tx
      .update(member)
      .set({
        ...change,
        // The daily email starts with applications from now on.
        ...(isOther && { digestedAt: sql`now()` }),
      })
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
    .update(applicationTable)
    .set({
      replyToken: sql`coalesce(${applicationTable.replyToken}, ${token})`,
    })
    .where(eq(applicationTable.id, applicationId))
    .returning({ token: applicationTable.replyToken })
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

/** Whose name an email to a candidate carries. */
async function findSender(tx: Tx, userId: string | null | undefined) {
  if (!userId) return undefined
  const [row] = await tx
    .select({
      name: user.name,
      email: user.email,
      signature: user.emailSignature,
    })
    .from(user)
    .where(eq(user.id, userId))
  return row
}

const defaultFooter = (company: string) =>
  `Sent by the hiring team of ${company}.`

/** What an email to a candidate says about who sent it, and where answers go. */
async function senderHeaders(
  tx: Tx,
  applicationId: string,
  sender: { name: string; email: string } | undefined,
) {
  const domain = getEnv().INBOUND_DOMAIN
  return {
    fromName: sender?.name,
    ...(domain
      ? await replyHeaders(tx, applicationId, domain)
      : { replyTo: sender?.email }),
  }
}

/** Makes other emails to the candidates of these applications wait, and what
 * changes, rejects or deletes them. Everyone locks these in the same order, and
 * only then the count of the daily limit. Returns those that still exist. */
async function lockExisting(tx: Tx, orgId: string, applicationIds: string[]) {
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
  return locked.map(({ id }) => id)
}

/** The same. Fails when one of them does not exist any more. */
async function lockForEmails(tx: Tx, orgId: string, applicationIds: string[]) {
  const locked = await lockExisting(tx, orgId, applicationIds)
  // Deleted since the caller found it.
  if (locked.length < applicationIds.length) {
    throw new Error('This application does not exist.')
  }
}

/** An email as its candidate gets it, to read before it goes. */
export type EmailPreview = {
  from?: string
  name: string
  to: string
  subject: string
  body: string
  /** The names of its buttons. Their links are secret. */
  actions: string[]
  footer: string
  attachments: string[]
  /** Another one when anything of the email is different. */
  version: string
}

/** Stops an email that nobody has read as it is now, and everything that would be
 * saved with it. */
export class NotPreviewed extends Error {
  email: EmailPreview
  constructor(email: EmailPreview) {
    super('This email was not read before it was sent.')
    this.email = email
  }
}

/**
 * Emails the candidates of one or more applications. Fills in the placeholders
 * for each of them. Leaves out the sample job, the only one with sample
 * candidates. Returns how many emails go, and for which applications the daily
 * limit stopped them. On HirePug Cloud it fails when they are more than the
 * company can still send today, unless `dailyLimit` says otherwise, and nothing
 * in the transaction may be kept then.
 */
export async function emailCandidates(
  tx: Tx,
  orgId: string,
  applicationIds: string[],
  text:
    | {
        subject: string
        body: string
        /** From `findAttached`. */
        files?: { id: string; name: string }[]
      }
    | TemplateKind,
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
    schedule,
    automaticStageId,
    previewed,
  }: {
    /** The team member who sends it. Without one, a full name that could contain
     * a link is shortened. */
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
    /** Not in the copy that the team reads. */
    action?: EmailAction | EmailAction[]
    footer?: string
    interviewId?: string
    attach?: (to: { name: string; email: string }) => EmailMessage['calendar']
    /** Without this, the emails count toward the daily limit and are refused
     * above it. */
    dailyLimit?:
      | 'counts, but is never refused'
      | 'does not count'
      /** In the order of `applicationIds`. */
      | 'records the rest as not sent'
    /** Sends it at a later time, and counts it on that day. Only for emails with
     * nothing more than a text and files. `id` is that of the email it replaces. */
    schedule?: { at: Date; id?: string }
    /** The stage whose automatic email this is. Nobody reads it before it goes,
     * so a full name that could contain a link is shortened here too. */
    automaticStageId?: string
    /** The `version` of the email that the sender has read, or '' for none. Fails
     * with `NotPreviewed` when the email is another one. */
    previewed?: string
  },
) {
  // Not in the validator, whose errors are not for people to read.
  const problem = schedule && sendAtProblem(schedule.at)
  if (problem) throw new Error(problem)
  const template =
    typeof text === 'string' ? await findTemplate(tx, orgId, text) : text
  const files = template.files ?? []
  const sender = await findSender(tx, sendAs)
  await lockForEmails(tx, orgId, applicationIds)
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

  rows.sort(
    (a, b) =>
      applicationIds.indexOf(a.applicationId) -
      applicationIds.indexOf(b.applicationId),
  )

  const going =
    dailyLimit === 'does not count'
      ? rows.length
      : await countEmails(tx, orgId, rows.length, {
          neverRefuse: dailyLimit === 'counts, but is never refused',
          partly: dailyLimit === 'records the rest as not sent',
          at: schedule?.at,
        })

  for (const [index, row] of rows.entries()) {
    const { applicationId, name, email, jobTitle, company } = row
    const fill = (value: string) =>
      fillTemplate(value, {
        candidate_first_name: firstName(name),
        candidate_full_name:
          senderId && !automaticStageId ? name : safeFullName(name),
        job_title: jobTitle,
        company_name: company,
      })
    const body = [fill(template.body), signed && sender?.signature, details]
      .filter(Boolean)
      .join('\n\n')
    // Line breaks are not allowed there.
    const subject = (prefix + fill(template.subject)).replace(/\s+/g, ' ')
    const record = {
      id: schedule?.id,
      organizationId: orgId,
      applicationId,
      interviewId,
      sentBy: senderId,
      // The account behind an automatic email can be deleted.
      sendAs: sendAs === senderId || !sender ? undefined : sendAs,
      automaticStageId,
      toCandidate: true,
      body,
    }
    if (index >= going) {
      await recordUnsentEmail(
        tx,
        { ...record, to: email, subject, unsentReason: 'daily_limit' },
        files,
      )
      continue
    }
    if (schedule) {
      const draft = {
        subject: template.subject,
        body: template.body,
        from: sendAs,
      }
      await scheduleEmail(
        tx,
        { ...record, to: email, subject, draft },
        schedule.at,
        files,
      )
      continue
    }
    const calendar = attach?.({ name, email })
    const content = { body, action, footer: footer ?? defaultFooter(company) }
    if (previewed !== undefined) {
      const shown = {
        from: sender && senderName(sender.name),
        name,
        to: email,
        subject,
        body,
        actions: [action ?? []].flat().map(({ label }) => label),
        footer: content.footer,
        attachments: [
          ...files.map((item) => item.name),
          ...(calendar ? [CALENDAR_FILE] : []),
        ],
      }
      // A file can be replaced by another one with the same name.
      const version = digest(
        shown,
        files.map(({ id }) => id),
      )
      if (version !== previewed) throw new NotPreviewed({ ...shown, version })
    }
    await queueEmail(
      tx,
      record,
      {
        to: email,
        subject,
        ...renderEmail(content),
        ...(await senderHeaders(tx, applicationId, sender)),
        calendar,
      },
      files,
    )
  }
  return {
    queued: going,
    notSent: rows.slice(going).map(({ applicationId }) => applicationId),
  }
}

/** Fails unless the viewer's emails for a job can carry this person's name. */
async function checkSender(
  tx: Tx,
  viewer: Viewer,
  jobId: string,
  sendAs: string,
) {
  if (sendAs === viewer.userId) return
  const senders = await listSenders(viewer, jobId, tx)
  if (!senders.some(({ id }) => id === sendAs)) throw new Error(senderRefused)
}

const sampleGetsNone = 'Sample candidates never get emails.'

const digest = (...parts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex')

type Sent = { queued: number; notSent: string[] }

/**
 * Sends an email, unless the same form has sent one before and its answer was
 * lost. Then nothing is sent: this returns what came of the first one, or fails
 * when the email was changed since. Lock the applications first, so that two
 * requests at once wait for each other.
 */
async function sendOnce(
  tx: Tx,
  { orgId, userId }: Viewer,
  /** A random text of the form. */
  requestId: string,
  applicationIds: string[],
  email: {
    subject: string
    body: string
    files?: Attached[]
    sendAs?: string
    sendAt?: Date
  },
  changedText: (first: Sent & { isScheduled: boolean }) => string,
  send: () => Promise<Sent>,
): Promise<Sent> {
  const { subject, body, files = [], sendAs, sendAt } = email
  // With who asks, so that nobody finds what someone else sent.
  const id = digest(requestId, orgId, userId, [...applicationIds].sort())
  const version = digest(
    requestId,
    subject,
    body,
    sendAs,
    sendAt,
    files.map((item) => [item.name, item.hash ?? item.id]),
  )
  const [first] = await tx
    .select()
    .from(emailRequest)
    .where(eq(emailRequest.id, id))
  if (!first) {
    const { queued, notSent } = await send()
    await tx.insert(emailRequest).values({
      id,
      organizationId: orgId,
      userId,
      version,
      queued,
      notSent,
      isScheduled: sendAt !== undefined,
    })
    return { queued, notSent }
  }
  if (first.version !== version) throw new Error(changedText(first))
  // Uploaded a second time.
  await deleteUnusedFiles(
    tx,
    files.flatMap((item) => (item.isNew ? item.id : [])),
  )
  return { queued: first.queued, notSent: first.notSent }
}

/** Sends an email to a candidate now, or at `sendAt`. For `requestId`, see
 * `sendOnce`. */
export const sendCandidateEmail = (
  viewer: Viewer,
  applicationId: string,
  text: { subject: string; body: string; files?: Attached[] },
  sendAs = viewer.userId,
  sendAt?: Date,
  requestId: string = randomUUID(),
) =>
  getDb().transaction(async (tx) => {
    await lockExisting(tx, viewer.orgId, [applicationId])
    await sendOnce(
      tx,
      viewer,
      requestId,
      [applicationId],
      { ...text, sendAs, sendAt },
      ({ isScheduled }) => savedBeforeText(isScheduled),
      async () => {
        const jobId = await checkApplication(
          tx,
          viewer,
          applicationId,
          'workWithCandidates',
        )
        await checkSender(tx, viewer, jobId, sendAs)
        const files = await findAttached(tx, viewer.orgId, text.files ?? [])
        const result = await emailCandidates(
          tx,
          viewer.orgId,
          [applicationId],
          { ...text, files },
          {
            senderId: viewer.userId,
            sendAs,
            signed: true,
            schedule: sendAt && { at: sendAt },
          },
        )
        if (result.queued === 0) throw new Error(sampleGetsNone)
        return result
      },
    )
  })

/**
 * Sends one email to each of several candidates, and leaves out those who were
 * deleted. When the daily limit has too few places left, it goes to the first of
 * them, and is recorded as not sent for the others. For `requestId`, see
 * `sendOnce`.
 */
export const sendBulkEmail = (
  viewer: Viewer,
  applicationIds: string[],
  text: { subject: string; body: string; files?: Attached[] },
  requestId: string = randomUUID(),
) =>
  getDb().transaction(async (tx) => {
    const locked = await lockExisting(tx, viewer.orgId, applicationIds)
    return sendOnce(
      tx,
      viewer,
      requestId,
      applicationIds,
      text,
      ({ queued, notSent }) => bulkSavedBeforeText(queued, notSent.length),
      async () => {
        // Not deleted, but of another company.
        const all = await tx.$count(
          application,
          inArray(application.id, applicationIds),
        )
        if (all > locked.length)
          throw new Error('This application does not exist.')
        if (all === 0)
          throw new Error('These candidates do not exist any more.')
        for (const id of locked)
          await checkApplication(tx, viewer, id, 'workWithCandidates')
        const files = await findAttached(tx, viewer.orgId, text.files ?? [])
        const result = await emailCandidates(
          tx,
          viewer.orgId,
          // In the order that was asked for, each of them once.
          [...new Set(applicationIds)].filter((id) => locked.includes(id)),
          { ...text, files },
          {
            senderId: viewer.userId,
            signed: true,
            dailyLimit: 'records the rest as not sent',
          },
        )
        if (result.queued + result.notSent.length === 0)
          throw new Error(sampleGetsNone)
        return result
      },
    )
  })

/** Which of these people left a stage last by a move that canceled its automatic
 * email. */
async function canceledByLeaving(
  tx: Tx,
  stageId: string,
  applicationIds: string[],
) {
  const leftAt = tx
    .select({ at: max(activity.createdAt) })
    .from(activity)
    .where(
      and(
        eq(activity.applicationId, emailMessage.applicationId),
        eq(activity.type, 'moved'),
        sql`${activity.data}->'from'->>'id' = ${stageId}`,
      ),
    )
  const rows = await tx
    .select({ id: emailMessage.applicationId })
    .from(emailMessage)
    .where(
      and(
        inArray(emailMessage.applicationId, applicationIds),
        eq(emailMessage.automaticStageId, stageId),
        eq(emailMessage.unsentReason, 'moved'),
        // Both have the time of the transaction of that move.
        eq(emailMessage.createdAt, leftAt),
      ),
    )
  return applicationIds.filter((id) => rows.some((row) => row.id === id))
}

/** Schedules the automatic email of a stage, if it has one that is turned on, for
 * people whom the viewer has just moved there. With `isUndo` only for those whom
 * the undone move took it away from. Returns nothing when nobody gets one. */
export async function startAutomaticEmails(
  tx: Tx,
  viewer: Viewer,
  stageId: string,
  /** The daily limit stops those at the end. */
  applicationIds: string[],
  isUndo: boolean,
): Promise<AutomaticEmails | undefined> {
  const { orgId, userId } = viewer
  const [found] = await tx
    .select({
      subject: stageAutomation.subject,
      body: stageAutomation.body,
      sendAs: stageAutomation.sendAs,
      delayMinutes: stageAutomation.delayMinutes,
      jobId: stage.jobId,
    })
    .from(stageAutomation)
    .innerJoin(stage, eq(stage.id, stageAutomation.stageId))
    .where(
      and(
        eq(stageAutomation.stageId, stageId),
        eq(stageAutomation.organizationId, orgId),
        eq(stageAutomation.active, true),
      ),
    )
  if (!found) return undefined
  const { subject, body, sendAs, delayMinutes, jobId } = found
  const { queued, notSent } = await emailCandidates(
    tx,
    orgId,
    isUndo
      ? await canceledByLeaving(tx, stageId, applicationIds)
      : applicationIds,
    { subject, body },
    {
      senderId: userId,
      sendAs: sendAs ?? undefined,
      dailyLimit: 'records the rest as not sent',
      schedule: { at: new Date(Date.now() + delayMinutes * 60_000) },
      automaticStageId: stageId,
    },
  )
  if (queued + notSent.length === 0) return undefined
  // As `whoCannotSend` will find at its time.
  const canSend =
    !sendAs ||
    (await listSenders(viewer, jobId, tx)).some(({ id }) => id === sendAs)
  return {
    queued,
    notSent: notSent.length,
    delayMinutes,
    cannotSend: canSend
      ? undefined
      : ((await findSender(tx, sendAs))?.name ?? 'Deleted user'),
  }
}

const isScheduled = eq(emailMessage.status, 'scheduled')

/** What is needed to send a scheduled email. Lock its application first. */
async function findScheduled(tx: Tx, condition: SQL | undefined) {
  const [row] = await tx
    .select({
      id: emailMessage.id,
      organizationId: emailMessage.organizationId,
      applicationId: application.id,
      jobId: application.jobId,
      sentBy: emailMessage.sentBy,
      sendAs: emailMessage.sendAs,
      stageId: application.stageId,
      applicationStatus: application.status,
      automaticStageId: emailMessage.automaticStageId,
      /** Whether that stage still sends its automatic email. */
      isTurnedOn: stageAutomation.active,
      subject: emailMessage.subject,
      body: emailMessage.body,
      draft: emailMessage.draft,
      status: emailMessage.status,
      scheduledFor: emailMessage.scheduledFor,
      savedAt: emailMessage.createdAt,
      to: candidate.email,
      company: organization.name,
      files: sql<{ id: string; name: string }[]>`(
        select coalesce(
          json_agg(json_build_object('id', ${emailAttachment.fileId}, 'name', ${emailAttachment.name}) order by ${emailAttachment.position}),
          '[]'
        )
        from ${emailAttachment}
        where ${emailAttachment.emailMessageId} = ${emailMessage.id}
      )`,
    })
    .from(emailMessage)
    .innerJoin(application, eq(application.id, emailMessage.applicationId))
    .innerJoin(candidate, eq(candidate.id, application.candidateId))
    .innerJoin(organization, eq(organization.id, application.organizationId))
    .leftJoin(
      stageAutomation,
      eq(stageAutomation.stageId, emailMessage.automaticStageId),
    )
    .where(condition)
  return row
}
type Scheduled = NonNullable<Awaited<ReturnType<typeof findScheduled>>>

/** Who can't send a scheduled email any more: whoever scheduled it, or the person
 * whose name it carries. By the same rules as when sending at once. */
async function whoCannotSend(
  tx: Tx,
  { organizationId: orgId, jobId, sentBy, draft }: Scheduled,
) {
  const [person] = sentBy
    ? await tx
        .select({ userId: member.userId, role: member.role })
        .from(member)
        .where(isMember(orgId, sentBy))
    : []
  const senders = person
    ? await listSenders({ orgId, ...person }, jobId, tx)
    : []
  const canSend = (userId: string) => senders.some(({ id }) => id === userId)
  if (!person || !canSend(person.userId)) return 'sender'
  // Not `sendAs`, which is empty once that account is deleted.
  if (draft?.from && !canSend(draft.from)) return 'send_as'
}

/** Why an automatic email is canceled when its time comes, if it is. */
function whyCanceled(email: Scheduled) {
  const { automaticStageId, stageId, applicationStatus, isTurnedOn } = email
  if (!automaticStageId) return undefined
  if (stageId !== automaticStageId) return 'moved'
  if (applicationStatus === 'rejected' || applicationStatus === 'withdrawn')
    return applicationStatus
  return isTurnedOn ? undefined : 'turned_off'
}

/** Turns a scheduled email into one that is being sent, to the address that the
 * candidate has now. */
async function sendScheduled(tx: Tx, email: Scheduled) {
  const { id, organizationId, applicationId, sentBy, sendAs } = email
  const { automaticStageId, subject, body, scheduledFor, to, company, files } =
    email
  await tx.delete(emailMessage).where(eq(emailMessage.id, id))
  await queueEmail(
    tx,
    {
      id,
      organizationId,
      applicationId,
      sentBy,
      sendAs,
      automaticStageId,
      toCandidate: true,
      body,
      scheduledFor,
    },
    {
      to,
      subject,
      ...renderEmail({ body, footer: defaultFooter(company) }),
      ...(await senderHeaders(
        tx,
        applicationId,
        await findSender(tx, sendAs ?? sentBy),
      )),
    },
    files,
  )
}

/** Stops scheduled emails, and gives back their places in the daily limit. */
async function stopScheduled(
  tx: Tx,
  orgId: string,
  condition: SQL | undefined,
  values: Pick<typeof emailMessage.$inferInsert, 'status' | 'unsentReason'>,
) {
  const stopped = await tx
    .update(emailMessage)
    // The conversation shows it where that happened.
    .set({ ...values, draft: null, createdAt: sql`now()` })
    .where(and(eq(emailMessage.organizationId, orgId), isScheduled, condition))
    .returning({ at: emailMessage.scheduledFor })
  await uncountEmails(
    tx,
    orgId,
    stopped.flatMap(({ at }) => at ?? []),
  )
}

/** Cancels what waits for people who were rejected, withdrew or were deleted. For
 * people who were moved, only the automatic email of the stage that they left. The
 * caller has locked their applications. */
export const cancelScheduledEmails = (
  tx: Tx,
  orgId: string,
  applicationIds: string[],
  unsentReason: 'rejected' | 'withdrawn' | 'moved' | 'deleted',
) =>
  stopScheduled(
    tx,
    orgId,
    and(
      inArray(emailMessage.applicationId, applicationIds),
      unsentReason === 'moved'
        ? isNotNull(emailMessage.automaticStageId)
        : undefined,
    ),
    {
      status: 'canceled',
      unsentReason,
    },
  )

/** Finds a scheduled email whose time has come, and locks its application.
 * Nothing for one that was moved, canceled, sent or deleted since. */
async function lockDue(tx: Tx, emailId: string) {
  const isDue = and(
    eq(emailMessage.id, emailId),
    isScheduled,
    lte(emailMessage.scheduledFor, sql`now()`),
  )
  const found = await findScheduled(tx, isDue)
  if (!found) return undefined
  await lockForEmails(tx, found.organizationId, [found.applicationId])
  return findScheduled(tx, isDue)
}

/** Sends a scheduled email whose time has come, or records why not. */
export const sendDueEmail = (emailId: string) =>
  getDb().transaction(async (tx) => {
    const email = await lockDue(tx, emailId)
    if (!email) return
    const { organizationId: orgId } = email
    const canceledFor = whyCanceled(email)
    const unsentReason =
      canceledFor ??
      (await whoCannotSend(tx, email)) ??
      ((await getBilling(orgId, tx))?.readOnly ? 'read_only' : undefined)
    if (unsentReason) {
      await stopScheduled(tx, orgId, eq(emailMessage.id, emailId), {
        status: canceledFor ? 'canceled' : 'not_sent',
        unsentReason,
      })
    } else await sendScheduled(tx, email)
  })

/** Records that this failed for the last time, unless another attempt comes. */
export const giveUpDueEmail = (emailId: string) =>
  getDb().transaction(async (tx) => {
    const email = await lockDue(tx, emailId)
    if (!email || (await hasAttemptLeft(tx, emailId))) return
    await stopScheduled(
      tx,
      email.organizationId,
      eq(emailMessage.id, emailId),
      { status: 'not_sent', unsentReason: 'error' },
    )
  })

/** Finds an email that waits for its time, for a change. Its sending and other
 * changes then wait. Fails when it does not wait any more. */
async function lockScheduled(
  tx: Tx,
  viewer: Viewer,
  applicationId: string,
  emailId: string,
) {
  await checkApplication(tx, viewer, applicationId, 'workWithCandidates')
  await lockForEmails(tx, viewer.orgId, [applicationId])
  const email = await findScheduled(
    tx,
    and(
      eq(emailMessage.id, emailId),
      eq(emailMessage.applicationId, applicationId),
    ),
  )
  if (!email?.scheduledFor) throw new Error('This email is not scheduled.')
  if (email.status === 'canceled') {
    throw new Error('This email was already canceled.')
  }
  if (email.status === 'not_sent') {
    throw new Error('This email is no longer scheduled.')
  }
  if (email.status !== 'scheduled') {
    throw new Error('This email has already been sent.')
  }
  return { ...email, scheduledFor: email.scheduledFor }
}

/** Replaces a scheduled email. Whoever saves is the one who sends it. */
export const editScheduledEmail = (
  viewer: Viewer,
  applicationId: string,
  emailId: string,
  /** When the version was saved that the viewer started from. */
  savedAt: Date,
  text: { subject: string; body: string; files?: Attached[] },
  sendAt: Date,
  sendAs = viewer.userId,
) =>
  getDb().transaction(async (tx) => {
    const email = await lockScheduled(tx, viewer, applicationId, emailId)
    if (email.automaticStageId) {
      throw new Error(
        "An automatic email can't be edited. Cancel it and write one yourself.",
      )
    }
    if (email.savedAt.getTime() !== savedAt.getTime()) {
      throw new Error(
        'Someone else changed this email in the meantime. Close this and edit it again.',
      )
    }
    await checkSender(tx, viewer, email.jobId, sendAs)
    const files = await findAttached(
      tx,
      viewer.orgId,
      text.files ?? [],
      emailId,
    )
    const isSameDay = limitDay(email.scheduledFor) === limitDay(sendAt)
    if (!isSameDay) await uncountEmails(tx, viewer.orgId, [email.scheduledFor])
    await tx.delete(emailMessage).where(eq(emailMessage.id, emailId))
    await emailCandidates(
      tx,
      viewer.orgId,
      [applicationId],
      { ...text, files },
      {
        senderId: viewer.userId,
        sendAs,
        signed: true,
        schedule: { at: sendAt, id: emailId },
        dailyLimit: isSameDay ? 'does not count' : undefined,
      },
    )
    await deleteUnusedFiles(
      tx,
      email.files.map(({ id }) => id),
    )
  })

export const sendScheduledNow = (
  viewer: Viewer,
  applicationId: string,
  emailId: string,
) =>
  getDb().transaction(async (tx) => {
    const email = await lockScheduled(tx, viewer, applicationId, emailId)
    const refused = await whoCannotSend(tx, email)
    if (refused) {
      const person = await findSender(
        tx,
        refused === 'sender' ? email.sentBy : email.sendAs,
      )
      throw new Error(
        `${person?.name ?? 'This person'} can't send emails for this job any more. ${
          email.automaticStageId
            ? 'Cancel this email and write one yourself.'
            : 'Edit the email to choose someone else.'
        }`,
      )
    }
    if (limitDay(email.scheduledFor) !== limitDay()) {
      await uncountEmails(tx, viewer.orgId, [email.scheduledFor])
      await countEmails(tx, viewer.orgId, 1)
    }
    await sendScheduled(tx, email)
  })

export const cancelScheduledEmail = (
  viewer: Viewer,
  applicationId: string,
  emailId: string,
) =>
  getDb().transaction(async (tx) => {
    await lockScheduled(tx, viewer, applicationId, emailId)
    await stopScheduled(tx, viewer.orgId, eq(emailMessage.id, emailId), {
      status: 'canceled',
    })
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
          url: `${getEnv().APP_URL}/dashboard/candidates?organization=${person.orgId}`,
        },
        footer: `You receive this once a day because you are on the ${person.company} team. You can change this in HirePug under "Notification settings".`,
      }),
    },
  )
}
