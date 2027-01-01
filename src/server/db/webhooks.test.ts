import { beforeAll, beforeEach, expect, it } from 'vitest'
import { tooManyWebhooks, webhookFormSchema } from '#/lib/webhooks.ts'
import type { WebhookInput } from '#/lib/webhooks.ts'
import { getDb } from '#/server/db/client.ts'
import { organization, user, webhookEndpoint } from '#/server/db/schema.ts'
import * as webhooks from '#/server/db/webhooks.ts'
import { createQueueTables } from '../../../test/queue.ts'

beforeAll(createQueueTables)

let ada: string
let orgA: string
let orgB: string

const input: WebhookInput = {
  url: 'https://tools.example.com/hook',
  events: ['application.created', 'application.hired'],
}

beforeEach(async () => {
  await getDb().delete(organization)
  await getDb().delete(user)
  const [person] = await getDb()
    .insert(user)
    .values({ name: 'Ada', email: 'ada@x.com' })
    .returning()
  const orgs = await getDb()
    .insert(organization)
    .values([
      { name: 'Acme', slug: 'acme' },
      { name: 'Other', slug: 'other' },
    ])
    .returning()
  ada = person!.id
  orgA = orgs[0]!.id
  orgB = orgs[1]!.id
})

it('adds, edits, switches and deletes, and returns the secret once', async () => {
  const { secret } = await webhooks.addWebhook(orgA, ada, {
    ...input,
    url: ` ${input.url} `,
  })
  const [added] = await webhooks.listWebhooks(orgA)
  expect(added).toEqual({ id: expect.any(String), ...input, active: true })
  expect(JSON.stringify(added)).not.toContain(secret)
  const id = added!.id

  // One thing at a time, so that the other stays as a teammate left it.
  await webhooks.updateWebhook(orgA, id, { url: 'https://new.example.com' })
  await webhooks.updateWebhook(orgA, id, { events: ['application.rejected'] })
  await webhooks.setWebhookActive(orgA, id, false)
  expect(await webhooks.listWebhooks(orgA)).toEqual([
    {
      id,
      url: 'https://new.example.com',
      events: ['application.rejected'],
      active: false,
    },
  ])
  const [stored] = await getDb().select().from(webhookEndpoint)
  expect(stored).toMatchObject({ secret, createdBy: ada })

  // It stays when who made it leaves.
  await getDb().delete(user)
  expect(await webhooks.listWebhooks(orgA)).toHaveLength(1)
  await webhooks.deleteWebhook(orgA, id)
  await webhooks.deleteWebhook(orgA, id)
  expect(await webhooks.listWebhooks(orgA)).toEqual([])
  for (const change of [
    () => webhooks.updateWebhook(orgA, id, input),
    () => webhooks.setWebhookActive(orgA, id, true),
    () => webhooks.testWebhook(orgA, id),
  ]) {
    await expect(change()).rejects.toThrow('does not exist any more')
  }
})

it('keeps the webhooks of other organizations out of reach', async () => {
  await webhooks.addWebhook(orgA, ada, input)
  const before = await webhooks.listWebhooks(orgA)
  const { id } = before[0]!
  expect(await webhooks.listWebhooks(orgB)).toEqual([])
  for (const change of [
    () => webhooks.updateWebhook(orgB, id, { url: 'https://evil.example.com' }),
    () => webhooks.setWebhookActive(orgB, id, false),
    () => webhooks.testWebhook(orgB, id),
  ]) {
    await expect(change()).rejects.toThrow('does not exist any more')
  }
  await webhooks.deleteWebhook(orgB, id)
  expect(await webhooks.listWebhooks(orgA)).toEqual(before)
})

const httpsOnly = 'Enter an address that starts with https://.'

it.each([
  'http://tools.example.com',
  'tools.example.com',
  'https:tools.example.com',
  'https://',
  '',
  'https://ada@tools.example.com',
  'https://ada:secret@tools.example.com',
])('refuses the address "%s"', async (url) => {
  await expect(
    webhooks.addWebhook(orgA, ada, { ...input, url }),
  ).rejects.toThrow(httpsOnly)
  await webhooks.addWebhook(orgA, ada, input)
  const [{ id } = { id: '' }] = await webhooks.listWebhooks(orgA)
  await expect(webhooks.updateWebhook(orgA, id, { url })).rejects.toThrow(
    httpsOnly,
  )
})

it('needs an event', async () => {
  await expect(
    webhooks.addWebhook(orgA, ada, { ...input, events: [] }),
  ).rejects.toThrow('Choose at least one event.')
  // The form says both at once.
  const { error } = webhookFormSchema.safeParse({ url: 'http://x.com' })
  expect(error?.issues.map(({ path, message }) => [path, message])).toEqual([
    [['url'], httpsOnly],
    [['events'], 'Choose at least one event.'],
  ])
  expect(
    webhookFormSchema.parse({ url: input.url, 'application.hired': 'on' }),
  ).toEqual({ url: input.url, events: ['application.hired'] })
})

it('has at most 10 for each organization, also at the same moment', async () => {
  const tries = await Promise.allSettled(
    Array.from({ length: 11 }, () => webhooks.addWebhook(orgA, ada, input)),
  )
  const refused = tries.filter((result) => result.status === 'rejected')
  expect(refused.map(({ reason }) => reason.message)).toEqual([tooManyWebhooks])
  expect(await webhooks.listWebhooks(orgA)).toHaveLength(10)
  await webhooks.addWebhook(orgB, ada, input)
})
