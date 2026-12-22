import { setTimeout as sleep } from 'node:timers/promises'
import type { EmailDriver } from '#/server/drivers/email/index.ts'
import { getEnv } from '#/server/env.ts'

export const resendDriver: EmailDriver = {
  async send({ to, subject, text, html, replyTo, calendar }, key) {
    const env = getEnv()
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(30_000),
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        // A retry after a lost answer does not send the email twice.
        'Idempotency-Key': key,
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [to],
        subject,
        text,
        html,
        reply_to: replyTo,
        attachments: calendar && [
          {
            filename: 'interview.ics',
            content: Buffer.from(calendar.content).toString('base64'),
            content_type: `text/calendar; charset=utf-8; method=${calendar.method}`,
          },
        ],
      }),
    })
    if (response.ok) return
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
