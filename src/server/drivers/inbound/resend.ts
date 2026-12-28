import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { MAX_RESUME_BYTES } from '#/lib/application.ts'
import { RECORD_TAG } from '#/server/drivers/email/resend.ts'
import type {
  InboundDriver,
  ReceivedEmail,
} from '#/server/drivers/inbound/index.ts'
import { getEnv } from '#/server/env.ts'

// See https://resend.com/docs/dashboard/receiving and, for the signature,
// https://docs.svix.com/receiving/verifying-payloads/how-manual

export class WebhookSignatureError extends Error {}

const TOLERANCE_SECONDS = 5 * 60

function verify(body: string, headers: Headers) {
  const id = headers.get('svix-id')
  const timestamp = headers.get('svix-timestamp')
  const age = Math.abs(Date.now() / 1000 - Number(timestamp || NaN))
  const key = getEnv().RESEND_WEBHOOK_SECRET!.replace('whsec_', '')
  const expected = createHmac('sha256', Buffer.from(key, 'base64'))
    .update(`${id}.${timestamp}.${body}`)
    .digest()
  const isSigned = (headers.get('svix-signature') ?? '')
    .split(' ')
    .some((signature) => {
      if (!signature.startsWith('v1,')) return false
      const given = Buffer.from(signature.slice(3), 'base64')
      return (
        given.length === expected.length && timingSafeEqual(given, expected)
      )
    })
  if (!id || !(age <= TOLERANCE_SECONDS) || !isSigned) {
    throw new WebhookSignatureError('Wrong signature.')
  }
}

const text = z
  .string()
  .nullish()
  .transform((value) => value ?? '')
const addresses = z
  .array(z.string())
  .nullish()
  .transform((list) => list ?? [])

/** Resend does not say which of these has the address that an email was
 * delivered to, so HirePug looks at all of them. */
const recipients = {
  to: addresses,
  cc: addresses,
  bcc: addresses,
  received_for: addresses,
}
const allOf = (email: z.infer<z.ZodObject<typeof recipients>>) => [
  ...email.to,
  ...email.cc,
  ...email.bcc,
  ...email.received_for,
]

const eventSchema = z.object({ type: z.string(), data: z.unknown() })
const receivedSchema = z.object({ email_id: z.string().min(1), ...recipients })

/** Sent, and then not delivered. */
const undelivered = ['email.bounced', 'email.suppressed', 'email.failed']
// The one thing that all of these have and that leads to our own record.
// Without it, the email is not one to a candidate.
const undeliveredSchema = z.object({
  tags: z.object({ [RECORD_TAG]: z.uuid() }),
})

const emailSchema = z.object({
  ...recipients,
  created_at: z.string().pipe(z.coerce.date()),
  from: text,
  subject: text,
  text,
  html: text,
  message_id: text,
  headers: z.record(z.string(), z.unknown()).nullish(),
  attachments: z
    .array(
      z.object({
        id: z.string(),
        filename: text,
        content_type: text,
        size: z.number().nullish(),
      }),
    )
    .nullish(),
})

/** Reads what Resend answers about an email. */
export function readEmail(id: string, answer: unknown): ReceivedEmail {
  const email = emailSchema.parse(answer)
  return {
    id,
    receivedAt: email.created_at,
    recipients: allOf(email),
    from: email.from,
    subject: email.subject,
    text: email.text,
    html: email.html,
    messageId: email.message_id,
    headers: new Map(
      Object.entries(email.headers ?? {}).map(([name, value]) => [
        name.toLowerCase(),
        String(value ?? ''),
      ]),
    ),
    attachments: (email.attachments ?? []).map((file) => ({
      id: file.id,
      name: file.filename,
      type: file.content_type,
      size: file.size ?? 0,
    })),
  }
}

/** Asks Resend about a received email. */
const ask = (path: string, signal: AbortSignal) =>
  fetch(`https://api.resend.com/emails/receiving/${path}`, {
    signal,
    headers: { Authorization: `Bearer ${getEnv().RESEND_API_KEY}` },
  })

const linkSchema = z.object({ download_url: z.url({ protocol: /^https$/ }) })

export const resendDriver: InboundDriver = {
  parseWebhook(body, headers) {
    verify(body, headers)
    const event = eventSchema.parse(JSON.parse(body))
    if (undelivered.includes(event.type)) {
      const { data } = undeliveredSchema.safeParse(event.data)
      return data && { type: 'undelivered', recordId: data.tags[RECORD_TAG] }
    }
    if (event.type !== 'email.received') return undefined
    const data = receivedSchema.parse(event.data)
    return {
      type: 'received',
      emailId: data.email_id,
      recipients: allOf(data),
    }
  },

  async fetchEmail(emailId) {
    const response = await ask(
      // Without `cid`, images inside the text come along in full.
      `${encodeURIComponent(emailId)}?html_format=cid`,
      AbortSignal.timeout(30_000),
    )
    if (!response.ok) throw new Error(`Resend: HTTP ${response.status}`)
    return response
      .json()
      .then((answer) => readEmail(emailId, answer))
      .catch(() => {
        // The error itself can quote the email, and this one is logged.
        throw new Error('Resend: unreadable answer')
      })
  },

  async fetchFile(emailId, fileId) {
    let status: number | undefined
    try {
      // For both requests: the queue gives a whole email 15 minutes.
      const signal = AbortSignal.timeout(30_000)
      const answer = await ask(
        `${encodeURIComponent(emailId)}/attachments/${encodeURIComponent(fileId)}`,
        signal,
      )
      status = answer.status
      const { download_url } = linkSchema.parse(await answer.json())
      // Another server, which must not get the key.
      const file = await fetch(download_url, { signal })
      status = file.status
      if (!file.ok) throw new Error()
      const chunks: Uint8Array[] = []
      let size = 0
      // Leaving the loop early ends the download.
      for await (const chunk of file.body ?? []) {
        size += chunk.byteLength
        if (size > MAX_RESUME_BYTES) return undefined
        chunks.push(chunk)
      }
      return Buffer.concat(chunks)
    } catch {
      // The error itself can have the link in it, and this one is logged.
      throw new Error(`Resend: no file (HTTP ${status ?? 'without an answer'})`)
    }
  },
}
