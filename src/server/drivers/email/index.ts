import { consoleDriver } from '#/server/drivers/email/console.ts'
import { resendDriver } from '#/server/drivers/email/resend.ts'
import { smtpDriver } from '#/server/drivers/email/smtp.ts'
import { getEnv } from '#/server/env.ts'

export type EmailMessage = {
  to: string
  subject: string
  text: string
  html: string
  /** Who gets the answer. */
  replyTo?: string
  /** A calendar file to attach, see server/calendar.ts. */
  calendar?: { method: 'REQUEST' | 'CANCEL'; content: string }
}

export type EmailDriver = {
  /** `key` is the same for every attempt to send one email. */
  send: (message: EmailMessage, key: string) => Promise<void>
}

const drivers = {
  console: consoleDriver,
  smtp: smtpDriver,
  resend: resendDriver,
}

export const getEmailDriver = (): EmailDriver => drivers[getEnv().EMAIL_DRIVER]
