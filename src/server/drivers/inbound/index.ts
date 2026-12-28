import { fakeDriver } from '#/server/drivers/inbound/fake.ts'
import { resendDriver } from '#/server/drivers/inbound/resend.ts'
import { getEnv } from '#/server/env.ts'

export { WebhookSignatureError } from '#/server/drivers/inbound/resend.ts'

/** What a webhook says about an email that came in. */
export type InboundEvent = {
  /** The provider's id, to get the email with. */
  emailId: string
  recipients: string[]
}

/** An email as the provider hands it over: nothing in it can be trusted. */
export type ReceivedEmail = {
  id: string
  receivedAt: Date
  /** All addresses that it was sent or delivered to. */
  recipients: string[]
  from: string
  subject: string
  text: string
  html: string
  messageId: string
  /** With names in small letters. */
  headers: Map<string, string>
}

export type InboundDriver = {
  /**
   * Checks the signature and reads the event. Undefined for events HirePug
   * does not need. Throws WebhookSignatureError for a wrong signature.
   */
  parseWebhook: (body: string, headers: Headers) => InboundEvent | undefined
  fetchEmail: (emailId: string) => Promise<ReceivedEmail>
}

export const getInboundDriver = (): InboundDriver =>
  getEnv().INBOUND_DRIVER === 'fake' ? fakeDriver : resendDriver
