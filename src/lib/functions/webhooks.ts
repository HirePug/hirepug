import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { keysOf } from '#/lib/jobs.ts'
import { requireAdmin, requireAdminEvenIfReadOnly } from '#/lib/middleware.ts'
import { webhookEvents } from '#/lib/webhooks.ts'
import * as webhooks from '#/server/db/webhooks.ts'

const webhookId = z.uuid()
// The data layer checks these, for a message people can read.
const url = z.string()
const events = z.array(z.enum(keysOf(webhookEvents)))

export const listWebhooks = createServerFn()
  .middleware([requireAdmin])
  .handler(({ context }) => webhooks.listWebhooks(context.orgId))

export const webhooksQuery = queryOptions({
  queryKey: ['webhooks'],
  queryFn: () => listWebhooks(),
})

export const addWebhook = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ url, events }))
  .handler(({ data, context }) =>
    webhooks.addWebhook(context.orgId, context.user.id, data),
  )

/** Changes only what is given. */
export const updateWebhook = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(
    z.object({ webhookId, url: url.optional(), events: events.optional() }),
  )
  .handler(({ data: { webhookId: id, ...input }, context }) =>
    webhooks.updateWebhook(context.orgId, id, input),
  )

export const setWebhookActive = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ webhookId, active: z.boolean() }))
  .handler(({ data, context }) =>
    webhooks.setWebhookActive(context.orgId, data.webhookId, data.active),
  )

export const testWebhook = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ webhookId }))
  .handler(({ data, context }) =>
    webhooks.testWebhook(context.orgId, data.webhookId),
  )

export const deleteWebhook = createServerFn({ method: 'POST' })
  .middleware([requireAdminEvenIfReadOnly])
  .validator(z.object({ webhookId }))
  .handler(({ data, context }) =>
    webhooks.deleteWebhook(context.orgId, data.webhookId),
  )
