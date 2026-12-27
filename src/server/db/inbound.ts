import { and, eq, sql } from 'drizzle-orm'
import type { Column } from 'drizzle-orm'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import { application, emailMessage, organization } from '#/server/db/schema.ts'
import type { ReceivedEmail } from '#/server/drivers/inbound/index.ts'
import { getEnv } from '#/server/env.ts'
import { htmlToText } from '#/server/sanitize.ts'

// Emails that candidates send. Anyone can write to a reply address, so the
// company and the application come only from the row that matches, never from
// anything else in the email.

const MAX_BODY = 100_000
const MAX_LINE = 1000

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

/** The applications that an email may belong to, the best match first. */
async function findMatches(tx: Tx, email: ReceivedEmail) {
  // One parameter each: an email can have any number of them.
  const oneOf = (column: Column, values: string[]) => {
    const list = sql`${sql.param(values)}::text[]`
    return {
      isListed: sql`${column} = any(${list})`,
      position: sql`array_position(${list}, ${column})`,
    }
  }
  const token = oneOf(
    application.replyToken,
    ownAddresses(email.recipients).flatMap(
      (address) => address.match(/^reply\+([0-9a-f]{32})@/)?.[1] ?? [],
    ),
  )
  const answered = oneOf(emailMessage.messageId, [
    ...messageIds(email.headers.get('in-reply-to')),
    ...messageIds(email.headers.get('references')).reverse(),
  ])
  const byToken = await tx
    .select({ id: application.id })
    .from(application)
    .where(token.isListed)
    .orderBy(token.position)
  const byMessage = await tx
    .select({ id: emailMessage.applicationId })
    .from(emailMessage)
    .where(
      and(
        answered.isListed,
        eq(emailMessage.direction, 'out'),
        eq(emailMessage.toCandidate, true),
      ),
    )
    .orderBy(answered.position)
  return new Set([...byToken, ...byMessage].flatMap(({ id }) => id ?? []))
}

/** Stores an email with the application that it answers. Drops it when there is
 * none, and when it is stored already. */
export function storeReceivedEmail(email: ReceivedEmail): Promise<void> {
  return getDb().transaction(async (tx) => {
    if (isAutomatic(email.headers)) return
    for (const applicationId of await findMatches(tx, email)) {
      const [found] = await tx
        .select({ organizationId: organization.id })
        .from(organization)
        .innerJoin(application, eq(application.organizationId, organization.id))
        .where(eq(application.id, applicationId))
        // Waits for a deletion, and then finds nothing. In the order in which
        // deleting an organization locks them, or the two could deadlock.
        .for('key share', { of: [organization, application] })
      if (!found) continue

      const sender = parseAddress(email.headers.get('from') || email.from)
      const text = email.text.trim() ? email.text : htmlToText(email.html)
      await tx
        .insert(emailMessage)
        .values({
          ...found,
          applicationId,
          direction: 'in',
          status: 'sent',
          // Not the reply address, which has the token.
          to: '',
          fromAddress: cleanLine(
            parseAddress(email.from).address || sender.address,
          ),
          fromName:
            cleanLine(
              sender.name.replace(/^\s*"|"\s*$/g, '').replace(/\\(.)/g, '$1'),
            ) || null,
          subject: cleanLine(email.subject),
          body: clean(text.replace(/\r\n?/g, '\n').trim(), MAX_BODY),
          messageId: messageIds(email.messageId)[0] ?? email.id,
          inReplyTo: messageIds(email.headers.get('in-reply-to'))[0],
          createdAt: email.receivedAt,
        })
        .onConflictDoNothing({
          target: [emailMessage.messageId, emailMessage.organizationId],
        })
      return
    }
  })
}
