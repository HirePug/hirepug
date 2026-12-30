import { consoleDriver } from '#/server/drivers/email/console.ts'
import { resendDriver } from '#/server/drivers/email/resend.ts'
import { smtpDriver } from '#/server/drivers/email/smtp.ts'
import { getEnv } from '#/server/env.ts'

export type EmailFile = { name: string; type: string; content: Buffer }

export type EmailMessage = {
  to: string
  subject: string
  text: string
  html: string
  /** Who sends it, in place of the name in EMAIL_FROM. */
  fromName?: string
  /** Who gets the answer. */
  replyTo?: string
  /** With angle brackets, as in the headers. */
  messageId?: string
  inReplyTo?: string
  /** Oldest first. */
  references?: string[]
  /** A calendar file to attach, see server/calendar.ts. */
  calendar?: { method: 'REQUEST' | 'CANCEL'; content: string }
  /** The rows in `file` of what is attached. The worker loads them. */
  fileIds?: string[]
  /** The row in `email_message`, if the email has one. */
  recordId?: string
}

export type EmailDriver = {
  /**
   * `key` is the same for every attempt to send one email. Returns the
   * `Message-ID` that the email got instead of its own, if that is known.
   */
  send: (
    message: EmailMessage & { files?: EmailFile[] },
    key: string,
  ) => Promise<string | undefined>
}

const drivers = {
  console: consoleDriver,
  smtp: smtpDriver,
  resend: resendDriver,
}

export const getEmailDriver = (): EmailDriver => drivers[getEnv().EMAIL_DRIVER]
