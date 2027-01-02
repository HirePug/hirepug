import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { CALENDAR_FILE } from '#/server/calendar.ts'
import { senderNamed } from '#/server/drivers/email/from.ts'
import type { EmailDriver } from '#/server/drivers/email/index.ts'
import { getEnv } from '#/server/env.ts'

/** Resend's events about an email name its row in `email_message` in this tag. */
export const RECORD_TAG = 'record'

/** Resend replaces our `Message-ID`, and tells the real one only when asked. */
async function findMessageId(sent: Response): Promise<string | undefined> {
  try {
    const { id } = z.object({ id: z.string() }).parse(await sent.json())
    const response = await fetch(
      `https://api.resend.com/emails/${encodeURIComponent(id)}`,
      {
        signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${getEnv().RESEND_API_KEY}` },
      },
    )
    return z
      .object({ message_id: z.string().regex(/^<[^\s<>]+>$/) })
      .parse(await response.json()).message_id
  } catch {
    // The email is sent, so this must not fail. Keys that may only send emails
    // always end up here.
    return undefined
  }
}

export const resendDriver: EmailDriver = {
  async send(message, key) {
    const { to, subject, text, html, replyTo, calendar, files } = message
    const { messageId, inReplyTo, references, recordId } = message
    const attached = [...(files ?? [])]
    if (calendar) {
      attached.push({
        name: CALENDAR_FILE,
        type: `text/calendar; charset=utf-8; method=${calendar.method}`,
        content: Buffer.from(calendar.content),
      })
    }
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(files ? 120_000 : 30_000),
      headers: {
        Authorization: `Bearer ${getEnv().RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        // A retry after a lost answer does not send the email twice.
        'Idempotency-Key': key,
      },
      body: JSON.stringify({
        from: senderNamed(message.fromName),
        to: [to],
        subject,
        text,
        html,
        reply_to: replyTo,
        headers: messageId && {
          'Message-ID': messageId,
          'In-Reply-To': inReplyTo,
          References: references?.join(' '),
        },
        // Emails to candidates, when HirePug receives events.
        tags: messageId && recordId && [{ name: RECORD_TAG, value: recordId }],
        attachments:
          attached.length > 0
            ? attached.map(({ name, type, content }) => ({
                filename: name,
                content: content.toString('base64'),
                content_type: type,
              }))
            : undefined,
      }),
    })
    if (response.ok) return messageId ? findMessageId(response) : undefined
    // Too many at once. The queue sends one by one, so waiting slows it down.
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after')) || 1
      await sleep(Math.min(seconds, 10) * 1000)
    }
    throw Object.assign(new Error((await response.text()).slice(0, 500)), {
      code: `HTTP ${response.status}`,
    })
  },
}
