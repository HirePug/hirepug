import type { InboundDriver } from '#/server/drivers/inbound/index.ts'
import { readEmail, resendDriver } from '#/server/drivers/inbound/resend.ts'

/**
 * Receives emails without asking anyone for them, for tests on localhost: the
 * id in the webhook is the email itself, as Resend's JSON in base64url. The
 * signature is checked as always.
 */
export const fakeDriver: InboundDriver = {
  parseWebhook: resendDriver.parseWebhook,
  fetchEmail: async (emailId) =>
    readEmail(
      emailId,
      JSON.parse(Buffer.from(emailId, 'base64url').toString()),
    ),
}
