import type { InboundDriver } from '#/server/drivers/inbound/index.ts'
import { z } from 'zod'
import { readEmail, resendDriver } from '#/server/drivers/inbound/resend.ts'

const read = (emailId: string): unknown =>
  JSON.parse(Buffer.from(emailId, 'base64url').toString())

const filesSchema = z.object({
  attachments: z.array(z.object({ id: z.string(), content: z.string() })),
})

/**
 * Receives emails without asking anyone for them, for tests on localhost: the
 * id in the webhook is the email itself, as Resend's JSON in base64url. The
 * signature is checked as always. Attachments have their `content` in base64.
 */
export const fakeDriver: InboundDriver = {
  parseWebhook: resendDriver.parseWebhook,
  fetchEmail: async (emailId) => readEmail(emailId, read(emailId)),
  fetchFile: async (emailId, fileId) => {
    const { attachments } = filesSchema.parse(read(emailId))
    const { content } = attachments.find(({ id }) => id === fileId)!
    return Buffer.from(content, 'base64')
  },
}
