import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  ne,
  notInArray,
  sql,
} from 'drizzle-orm'
import type { Column, SQL } from 'drizzle-orm'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { MAX_RECEIVED, noLongerListed } from '#/lib/application.ts'
import { unsentStatuses } from '#/lib/email-templates.ts'
import { isToReview } from '#/server/db/applications.ts'
import { applicationUrl, emailTeam } from '#/server/db/emails.ts'
import { listAnswerRecipients } from '#/server/db/job-access.ts'
import type { Viewer } from '#/server/db/job-access.ts'
import { addNotifications, whoWants } from '#/server/db/notifications.ts'
import {
  application,
  applicationTable,
  candidate,
  emailAttachment,
  emailMessage,
  file,
  job,
  organization,
} from '#/server/db/schema.ts'
import type { ReceivedEmail } from '#/server/drivers/inbound/index.ts'
import { getEnv } from '#/server/env.ts'
import { htmlToText } from '#/server/sanitize.ts'

// Emails that candidates send. Anyone can write to a reply address, so the
// company and the application come only from the row that matches. The address of
// the sender, which anyone can forge, only gets an email under "Needs review".

const MAX_BODY = 100_000
const MAX_LINE = 1000
/** How many answers a day the team hears of, for each application. Anyone with
 * the address could otherwise flood them. */
const MAX_NOTIFICATIONS = 10
/** How many emails of one candidate wait under "Needs review". Anyone who forges
 * the address could otherwise fill the storage. */
const MAX_TO_REVIEW = 20

/** Reads "Name <address>", or an address alone. */
function parseAddress(value: string) {
  const start = value.lastIndexOf('<')
  if (start < 0) return { name: '', address: value.trim() }
  return {
    name: value.slice(0, start),
    address: value
      .slice(start + 1)
      .split('>')[0]!
      .trim(),
  }
}

/** Those of the addresses that are at INBOUND_DOMAIN, in small letters. */
export const ownAddresses = (recipients: string[]) =>
  recipients
    .map((recipient) => parseAddress(recipient).address.toLowerCase())
    .filter((address) =>
      address.endsWith(`@${getEnv().INBOUND_DOMAIN?.toLowerCase()}`),
    )

/** Prepares a text for the database. Postgres refuses NUL characters, and the
 * token in a quoted reply address is only for the candidate. */
function clean(text: string, max: number) {
  const safe = text
    .replaceAll('\0', '')
    .replace(/reply(\+|%2b)[0-9a-f]{32}/gi, 'reply')
  return safe.length > max ? `${safe.slice(0, max)}…` : safe
}
const cleanLine = (text: string) =>
  clean(text.replace(/\s+/g, ' ').trim(), MAX_LINE)

/** The name and the address that HirePug shows as the sender's. */
function senderOf(email: ReceivedEmail) {
  const sender = parseAddress(email.headers.get('from') || email.from)
  return {
    fromAddress: cleanLine(parseAddress(email.from).address || sender.address),
    fromName:
      cleanLine(
        sender.name.replace(/^\s*"|"\s*$/g, '').replace(/\\(.)/g, '$1'),
      ) || null,
  }
}

/** The name of an attachment, as it is shown and stored. Without characters
 * that nobody sees, or that turn the text after them around. */
export const cleanFileName = (name: string) =>
  clean(
    name.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Bidi_Control}]/gu, ''),
    Infinity,
  )
    // The end has the extension.
    .slice(-200)
    // Not half an emoji, which would be stored as another character.
    .replace(/^\p{Surrogate}/u, '')
    .trim() || 'Unnamed file'

/** Ids as they are in headers. Not longer than an index of Postgres can take. */
const messageIds = (header = '') => header.match(/<[!-;=?-~]{1,1000}>/g) ?? []

/** Answers of a mail server or an app, and mailing lists. */
function isAutomatic(headers: ReceivedEmail['headers']) {
  const value = (name: string) =>
    headers.get(name)?.split(';')[0]!.trim().toLowerCase()
  return (
    (value('auto-submitted') || 'no') !== 'no' ||
    ['bulk', 'list'].includes(value('precedence') ?? '')
  )
}

/** The tokens of the reply addresses that an email went to. */
const replyTokens = (email: ReceivedEmail) =>
  ownAddresses(email.recipients).flatMap(
    (address) => address.match(/^reply\+([0-9a-f]{32})@/)?.[1] ?? [],
  )

/** The ids of the emails that this one answers, the latest first. */
const answeredIds = ({ headers }: ReceivedEmail) => [
  ...messageIds(headers.get('in-reply-to')),
  ...messageIds(headers.get('references')).reverse(),
]

/** For queries: whether a column has one of these values, and which. As one
 * parameter, because an email can have any number of them. */
function oneOf(column: Column, values: string[]) {
  const list = sql`${sql.param(values)}::text[]`
  return {
    isListed: sql`${column} = any(${list})`,
    position: sql`array_position(${list}, ${column})`,
  }
}

/** The emails that this one answers, the latest first. */
const answeredBy = (email: ReceivedEmail) =>
  oneOf(emailMessage.messageId, answeredIds(email))

const isToCandidate = and(
  eq(emailMessage.direction, 'out'),
  eq(emailMessage.toCandidate, true),
)

/** The applications that an email may belong to, the best match first. Also of a
 * candidate in Recently deleted, who may be restored. */
async function findMatches(tx: Tx, email: ReceivedEmail) {
  const token = oneOf(applicationTable.replyToken, replyTokens(email))
  const answered = answeredBy(email)
  const byToken = await tx
    .select({ id: applicationTable.id })
    .from(applicationTable)
    .where(token.isListed)
    .orderBy(token.position)
  const byMessage = await tx
    .select({ id: emailMessage.applicationId })
    .from(emailMessage)
    .where(and(answered.isListed, isToCandidate))
    .orderBy(answered.position)
  return new Set([...byToken, ...byMessage].flatMap(({ id }) => id ?? []))
}

/** Who wrote the email that this one answers, and whose name it carries. If
 * nobody did, or that is not known, those of the last one to the candidate. */
async function findWriters(
  tx: Tx,
  applicationId: string,
  answered?: ReturnType<typeof answeredBy>,
): Promise<string[]> {
  const isAboutThis = and(
    eq(emailMessage.applicationId, applicationId),
    isToCandidate,
  )
  const people = { sentBy: emailMessage.sentBy, sendAs: emailMessage.sendAs }
  const [exact] = answered
    ? await tx
        .select(people)
        .from(emailMessage)
        .where(and(isAboutThis, answered.isListed))
        .orderBy(answered.position)
        .limit(1)
    : []
  const [last] = exact?.sentBy
    ? [exact]
    : await tx
        .select(people)
        .from(emailMessage)
        .where(
          and(
            isAboutThis,
            isNotNull(emailMessage.sentBy),
            notInArray(emailMessage.status, [...unsentStatuses]),
          ),
        )
        .orderBy(desc(emailMessage.createdAt))
        .limit(1)
  return [last?.sentBy, last?.sendAs].flatMap((id) => id ?? [])
}

/** Tells the team about an answer that an application just got. Nothing that the email
 * says is in it: a copy would stay in their inboxes after the candidate is
 * deleted, and anyone could put links in an email from HirePug. Nobody hears of one
 * in Recently deleted. */
async function notifyTeam(
  tx: Tx,
  applicationId: string,
  answer: Pick<
    typeof emailMessage.$inferSelect,
    'id' | 'fromAddress' | 'createdAt'
  >,
  writerIds: string[],
  attachedBy?: string,
) {
  const [about] = await tx
    .select({
      orgId: applicationTable.organizationId,
      jobId: applicationTable.jobId,
      jobTitle: job.title,
      name: candidate.fullName,
      email: candidate.email,
    })
    .from(applicationTable)
    .innerJoin(job, eq(job.id, applicationTable.jobId))
    .innerJoin(candidate, eq(candidate.id, applicationTable.candidateId))
    .where(eq(applicationTable.id, applicationId))
    // Two answers at once count each other. Whoever only refers to the
    // application can go on.
    .for('no key update', { of: applicationTable })
  const recent = await tx.$count(
    emailMessage,
    and(
      eq(emailMessage.applicationId, applicationId),
      eq(emailMessage.direction, 'in'),
      ne(emailMessage.id, answer.id),
      // Also later ones: an email can be attached long after it was received.
      sql`${emailMessage.createdAt} - ${answer.createdAt.toISOString()}::timestamptz between interval '-24 hours' and interval '24 hours'`,
    ),
  )
  if (!about || recent >= MAX_NOTIFICATIONS) return
  const people = await listAnswerRecipients(
    tx,
    about.orgId,
    about.jobId,
    writerIds,
    attachedBy,
  )
  const isCandidate =
    answer.fromAddress?.toLowerCase() === about.email.toLowerCase()
  const byEmail = await whoWants(tx, about.orgId, people, 'answerEmails')
  await emailTeam(tx, about.orgId, applicationId, byEmail, {
    subject: `New answer ${isCandidate ? 'from' : 'about'} ${about.name}: ${about.jobTitle}`,
    body: 'There is a new answer to read in HirePug. Write back there too: an answer to this email does not reach the candidate.',
    url: `${applicationUrl(applicationId)}?tab=emails#timeline`,
  })
  await addNotifications(tx, people, {
    organizationId: about.orgId,
    applicationId,
    type: 'answer',
    emailMessageId: answer.id,
  })
}

/** Finds an application, which then stays until `tx` ends. The condition is about
 * `table`. */
export async function holdApplication(
  tx: Tx,
  condition: SQL | undefined,
  table: typeof application | typeof applicationTable = application,
) {
  const [found] = await tx
    .select({
      organizationId: organization.id,
      applicationId: table.id,
    })
    .from(organization)
    .innerJoin(table, eq(table.organizationId, organization.id))
    .where(condition)
    // Waits for a deletion, and then finds nothing. In the order in which
    // deleting an organization locks them, or the two could deadlock.
    .for('key share')
  return found
}

/** The candidate who seems to have sent an email. Undefined if that is not clear,
 * or if too many of theirs wait already. */
async function findSender(tx: Tx, email: ReceivedEmail) {
  const [found, another] = await tx
    .select({ organizationId: organization.id, candidateId: candidate.id })
    .from(organization)
    .innerJoin(candidate, eq(candidate.organizationId, organization.id))
    .where(
      and(
        eq(
          sql`lower(${candidate.email})`,
          sql`lower(${senderOf(email).fromAddress})`,
        ),
        eq(candidate.isSample, false),
      ),
    )
    .limit(2)
    // As in `holdApplication`.
    .for('key share')
  if (!found || another) return undefined
  // Two emails at once count each other.
  await tx
    .select({ id: candidate.id })
    .from(candidate)
    .where(eq(candidate.id, found.candidateId))
    .for('no key update')
  const waiting = await tx.$count(
    emailMessage,
    eq(emailMessage.candidateId, found.candidateId),
  )
  return waiting < MAX_TO_REVIEW ? found : undefined
}

/** For an email that matches no application: whether it still answers one of
 * HirePug's. That application was deleted, and the answer is for its company
 * only, also when the sender is a candidate of another one. */
const answersDeleted = (email: ReceivedEmail) =>
  replyTokens(email).length > 0 ||
  answeredIds(email).some((id) =>
    id.toLowerCase().endsWith(`@${getEnv().INBOUND_DOMAIN?.toLowerCase()}>`),
  )

/** Whether one more email would be too many for an application, in any 24 hours
 * around the time it was received: an email that is tried again comes late. */
async function isFull(tx: Tx, applicationId: string, receivedAt: Date) {
  // Several emails at once count each other.
  await tx
    .select({ id: applicationTable.id })
    .from(applicationTable)
    .where(eq(applicationTable.id, applicationId))
    .for('no key update')
  const at = sql`${receivedAt.toISOString()}::timestamptz`
  // Each email with the one that makes it `MAX_RECEIVED`.
  const others = tx
    .select({
      first: emailMessage.createdAt,
      last: sql`lead(${emailMessage.createdAt}, ${MAX_RECEIVED - 1}) over (order by ${emailMessage.createdAt})`.as(
        'last',
      ),
    })
    .from(emailMessage)
    .where(
      and(
        eq(emailMessage.applicationId, applicationId),
        eq(emailMessage.direction, 'in'),
        sql`${emailMessage.createdAt} between ${at} - interval '24 hours' and ${at} + interval '24 hours'`,
      ),
    )
    .as('others')
  const full = await tx.$count(
    others,
    and(
      isNotNull(others.last),
      sql`greatest(${others.last}, ${at}) - least(${others.first}, ${at}) <= interval '24 hours'`,
    ),
  )
  return full > 0
}

type Target = {
  organizationId: string
  /** The application that an email answers. */
  applicationId?: string
  /** Or the candidate it seems to come from, for "Needs review". */
  candidateId?: string
}

/** Where an email goes. Undefined for one to drop. */
async function findTarget(
  tx: Tx,
  email: ReceivedEmail,
): Promise<Target | undefined> {
  if (isAutomatic(email.headers)) return undefined
  for (const applicationId of await findMatches(tx, email)) {
    const found = await holdApplication(
      tx,
      eq(applicationTable.id, applicationId),
      applicationTable,
    )
    // Above the limit, it does not go to the next match either.
    if (found)
      return (await isFull(tx, applicationId, email.receivedAt))
        ? undefined
        : found
  }
  return answersDeleted(email) ? undefined : findSender(tx, email)
}

const idOf = (email: ReceivedEmail) =>
  messageIds(email.messageId)[0] ?? email.id

/** The company that gets an email. Undefined for one to drop, and for one that
 * is stored already. */
export const findReceiver = (email: ReceivedEmail) =>
  getDb().transaction(async (tx) => {
    const target = await findTarget(tx, email)
    if (!target) return undefined
    const { organizationId } = target
    const stored = await tx.$count(
      emailMessage,
      and(
        eq(emailMessage.messageId, idOf(email)),
        eq(emailMessage.organizationId, organizationId),
      ),
    )
    return stored ? undefined : organizationId
  })

/** An attachment to list with an email, with its file if that was saved. */
export type Attachment = {
  name: string
  saved?: Pick<
    typeof file.$inferInsert,
    'storageKey' | 'mimeType' | 'sizeBytes'
  >
  /** Whether HirePug could not get or store it. */
  notFetched?: boolean
}

/** Makes others wait who store this email, or look whether it is stored. */
const holdStoring = (tx: Tx, email: ReceivedEmail) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`receive-email:${email.id}`}))`,
  )

/** Stores an email with the application that it answers, and tells the team, or
 * under "Needs review". Returns false when it drops it, and when it is stored
 * already. */
export function storeReceivedEmail(
  email: ReceivedEmail,
  attachments: Attachment[],
): Promise<boolean> {
  return getDb().transaction(async (tx) => {
    await holdStoring(tx, email)
    const target = await findTarget(tx, email)
    if (!target) return false
    const { organizationId, applicationId } = target
    const text = email.text.trim() ? email.text : htmlToText(email.html)
    const [stored] = await tx
      .insert(emailMessage)
      .values({
        ...target,
        direction: 'in',
        status: 'sent',
        // Not the reply address, which has the token.
        to: '',
        ...senderOf(email),
        subject: cleanLine(email.subject),
        body: clean(text.replace(/\r\n?/g, '\n').trim(), MAX_BODY),
        messageId: idOf(email),
        inReplyTo: messageIds(email.headers.get('in-reply-to'))[0],
        createdAt: email.receivedAt,
      })
      .onConflictDoNothing({
        target: [emailMessage.messageId, emailMessage.organizationId],
      })
      .returning({
        id: emailMessage.id,
        fromAddress: emailMessage.fromAddress,
        createdAt: emailMessage.createdAt,
      })
    if (!stored) return false
    for (const [
      position,
      { name, saved, notFetched },
    ] of attachments.entries()) {
      const [row] = saved
        ? await tx
            .insert(file)
            .values({ ...saved, organizationId, originalName: name })
            .returning({ id: file.id })
        : []
      await tx.insert(emailAttachment).values({
        organizationId,
        emailMessageId: stored.id,
        fileId: row?.id,
        notFetched,
        name,
        position,
      })
    }
    if (applicationId) {
      const writerIds = await findWriters(tx, applicationId, answeredBy(email))
      await notifyTeam(tx, applicationId, stored, writerIds)
    }
    return true
  })
}

/** Attaches an email under "Needs review" to an application of the candidate
 * whose address it came from, and tells the team. Fails when a teammate was
 * faster. */
export const attachEmail = (
  viewer: Viewer,
  emailId: string,
  applicationId: string,
) =>
  getDb().transaction(async (tx) => {
    const isTheEmail = and(eq(emailMessage.id, emailId), isToReview(viewer))
    const [listed] = await tx
      .select({ candidateId: emailMessage.candidateId })
      .from(emailMessage)
      .where(isTheEmail)
    if (!listed?.candidateId) throw new Error(noLongerListed)
    const found = await holdApplication(
      tx,
      and(
        eq(application.id, applicationId),
        eq(application.organizationId, viewer.orgId),
        eq(application.candidateId, listed.candidateId),
      ),
    )
    if (!found) throw new Error('This application does not exist.')
    const [attached] = await tx
      .update(emailMessage)
      .set({ applicationId, candidateId: null })
      .where(isTheEmail)
      .returning({
        id: emailMessage.id,
        fromAddress: emailMessage.fromAddress,
        createdAt: emailMessage.createdAt,
      })
    if (!attached) throw new Error(noLongerListed)
    const writerIds = await findWriters(tx, applicationId)
    await notifyTeam(tx, applicationId, attached, writerIds, viewer.userId)
  })

/** Whether an email was stored with these files, for any company. When storing it
 * failed because the connection broke, the database can still be busy with it:
 * this waits. */
export const areFilesStored = (email: ReceivedEmail, storageKeys: string[]) =>
  getDb().transaction(async (tx) => {
    await tx.execute(sql`set local lock_timeout = '10s'`)
    await holdStoring(tx, email)
    const stored = await tx.$count(file, inArray(file.storageKey, storageKeys))
    return stored > 0
  })

/** Records that an email to a candidate did not arrive. Does nothing for any
 * other email. */
export const markNotDelivered = (recordId: string) =>
  getDb()
    .update(emailMessage)
    .set({ status: 'failed' })
    .where(and(eq(emailMessage.id, recordId), isToCandidate))
