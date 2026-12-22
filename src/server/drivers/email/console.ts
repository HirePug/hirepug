import type { EmailDriver } from '#/server/drivers/email/index.ts'

export const consoleDriver: EmailDriver = {
  async send({ to, subject, text, replyTo, calendar }) {
    const reply = replyTo ? `\nReply-To: ${replyTo}` : ''
    const file = calendar ? `\n\n${calendar.content}` : ''
    console.log(
      `[email] To: ${to}${reply}\nSubject: ${subject}\n\n${text}${file}\n`,
    )
  },
}
