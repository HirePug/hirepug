import { z } from 'zod'
import { keysOf } from '#/lib/jobs.ts'

/** What a webhook can be told, in the words of the settings. */
export const webhookEvents = {
  'application.created': 'Someone applies or is added',
  'application.stage_changed': 'Someone moves to another stage',
  'application.hired': 'Someone is hired',
  'application.rejected': 'Someone is rejected',
}
export type WebhookEvent = keyof typeof webhookEvents

export const MAX_WEBHOOKS = 10
export const tooManyWebhooks = `You can have up to ${MAX_WEBHOOKS} webhooks.`
export const notPublic = 'This address is not on the public internet.'

const badAddress = 'Enter an address that starts with https://.'

export const webhookSchema = z.object({
  url: z
    .string()
    .trim()
    .max(2000, 'Use at most 2,000 characters.')
    .refine((text) => {
      // `new URL` also takes "https:host".
      if (!/^https:\/\//i.test(text) || !URL.canParse(text)) return false
      const { username, password } = new URL(text)
      return !username && !password
    }, badAddress),
  events: z
    .array(z.enum(keysOf(webhookEvents)))
    .min(1, 'Choose at least one event.'),
})
export type WebhookInput = z.infer<typeof webhookSchema>

/** The same for a form with a checkbox for each event. */
export const webhookFormSchema = z.preprocess(
  (form: Record<string, unknown>) => ({
    url: form.url,
    events: keysOf(webhookEvents).filter((event) => event in form),
  }),
  webhookSchema,
)
