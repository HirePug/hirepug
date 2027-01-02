import net from 'node:net'
import { createTransport } from 'nodemailer'
import type { Transporter } from 'nodemailer'
import { CALENDAR_FILE } from '#/server/calendar.ts'
import type { EmailDriver } from '#/server/drivers/email/index.ts'
import { senderNamed } from '#/server/drivers/email/from.ts'
import { getEnv } from '#/server/env.ts'

let transport: Transporter | undefined

export const smtpDriver: EmailDriver = {
  async send({ calendar, files, fromName, ...message }) {
    const env = getEnv()
    transport ??= createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      // Port 465 is TLS from the start. Others upgrade with STARTTLS.
      secure: env.SMTP_PORT === 465,
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD },
      // Connects with the system's own lookup. Nodemailer asks the DNS server
      // itself, also for localhost, and waits 5 seconds when an answer is lost.
      getSocket({ host, port }, callback) {
        const connect = (patience?: number) => {
          const failed = (error: Error) => {
            // Each address but the last had half a second, so that one that is
            // down does not hold up every email. Now they get longer.
            if (error instanceof AggregateError && !patience) connect(10_000)
            else callback(error)
          }
          const connection = net.connect({
            host,
            port: Number(port),
            autoSelectFamilyAttemptTimeout: patience,
          })
          connection.once('error', failed)
          connection.once('connect', () => {
            connection.off('error', failed)
            callback(null, { connection })
          })
        }
        connect()
      },
    })
    await transport.sendMail({
      from: senderNamed(fromName),
      ...message,
      attachments: files?.map(({ name, type, content }) => ({
        filename: name,
        contentType: type,
        content,
      })),
      icalEvent: calendar && { ...calendar, filename: CALENDAR_FILE },
    })
  },
}
