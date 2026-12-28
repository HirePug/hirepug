import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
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

const emailSchema = z.object({
  ...recipients,
  created_at: z.string().pipe(z.coerce.date()),
  from: text,
  subject: text,
  text,
  html: text,
  message_id: text,
  headers: z.record(z.string(), z.unknown()).nullish(),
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
  }
}

export const resendDriver: InboundDriver = {
  parseWebhook(body, headers) {
    verify(body, headers)
    const event = eventSchema.parse(JSON.parse(body))
    if (event.type !== 'email.received') return undefined
    const data = receivedSchema.parse(event.data)
    return { emailId: data.email_id, recipients: allOf(data) }
  },

  async fetchEmail(emailId) {
    const response = await fetch(
      // Without `cid`, images inside the text come along in full.
      `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}?html_format=cid`,
      {
        signal: AbortSignal.timeout(30_000),
        headers: { Authorization: `Bearer ${getEnv().RESEND_API_KEY}` },
      },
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
}
