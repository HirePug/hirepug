import { senderNamed } from '#/server/drivers/email/from.ts'
import type { EmailDriver } from '#/server/drivers/email/index.ts'

export const consoleDriver: EmailDriver = {
  async send({ to, subject, text, calendar, files, ...message }) {
    const headers = Object.entries({
      From: message.fromName && senderNamed(message.fromName),
      'Reply-To': message.replyTo,
      'Message-ID': message.messageId,
      'In-Reply-To': message.inReplyTo,
      References: message.references?.join(' '),
    })
      .map(([name, value]) => (value ? `\n${name}: ${value}` : ''))
      .join('')
    const file = calendar ? `\n\n${calendar.content}` : ''
    const names = files
      ? `\n\nFiles: ${files.map(({ name }) => name).join(', ')}`
      : ''
    console.log(
      `[email] To: ${to}${headers}\nSubject: ${subject}\n\n${text}${names}${file}\n`,
    )
  },
}
