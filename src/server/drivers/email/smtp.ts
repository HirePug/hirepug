import net from 'node:net'
import { createTransport } from 'nodemailer'
import type { Transporter } from 'nodemailer'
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
        const connection = net.connect({ host, port: Number(port) })
        connection.once('error', callback)
        connection.once('connect', () => {
          connection.off('error', callback)
          callback(null, { connection })
        })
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
      icalEvent: calendar && { ...calendar, filename: 'interview.ics' },
    })
  },
}
