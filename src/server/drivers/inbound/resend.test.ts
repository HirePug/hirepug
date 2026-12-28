import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WebhookSignatureError, resendDriver } from './resend.ts'

// The example in Svix's documentation, which Resend signs its webhooks with:
// https://docs.svix.com/receiving/verifying-payloads/how-manual
const secret = 'whsec_plJ3nmyCDGBKInavdOK15jsl'
const body = '{"event_type":"ping","data":{"success":true}}'
const timestamp = 1731705121
const signature = 'v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0='
const signed = {
  'svix-id': 'msg_loFOjxBNrRLzqYUf',
  'svix-timestamp': String(timestamp),
  'svix-signature': signature,
}

const env = vi.hoisted(() => ({
  RESEND_API_KEY: 're_key',
  RESEND_WEBHOOK_SECRET: '',
}))
vi.mock('#/server/env.ts', () => ({ getEnv: () => env }))

beforeEach(() => {
  env.RESEND_WEBHOOK_SECRET = secret
  vi.useFakeTimers({ now: timestamp * 1000, toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const parse =
  (headers: Record<string, string>, text = body) =>
  () =>
    resendDriver.parseWebhook(text, new Headers(headers))

it('accepts a correct signature, also as one of several', () => {
  const other = `v1,${'A'.repeat(43)}=`
  for (const value of [signature, `${other} ${signature}`, `v2,x ${signature}`])
    // The example is no event of Resend's, which is noticed after the signature.
    expect(parse({ ...signed, 'svix-signature': value })).not.toThrow(
      WebhookSignatureError,
    )
})

it('refuses a changed body, id or signature, and missing headers', () => {
  expect(parse(signed, `${body} `)).toThrow(WebhookSignatureError)
  for (const change of [
    { 'svix-id': 'msg_other' },
    { 'svix-timestamp': String(timestamp + 1) },
    { 'svix-signature': signature.replace('v1,', 'v2,') },
    { 'svix-signature': signature.replace('v1,', '') },
    { 'svix-signature': 'v1,' },
  ]) {
    expect(parse({ ...signed, ...change })).toThrow(WebhookSignatureError)
  }
  for (const name of Object.keys(signed)) {
    const { [name]: _, ...rest } = signed as Record<string, string>
    expect(parse(rest), name).toThrow(WebhookSignatureError)
  }
})

it('refuses another secret', () => {
  env.RESEND_WEBHOOK_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'
  expect(parse(signed)).toThrow(WebhookSignatureError)
})

it.each([
  [-301, true],
  [-299, false],
  [299, false],
  [301, true],
])('%i seconds from the timestamp, refuses: %s', (seconds, refused) => {
  vi.setSystemTime((timestamp + seconds) * 1000)
  if (refused) expect(parse(signed)).toThrow(WebhookSignatureError)
  else expect(parse(signed)).not.toThrow(WebhookSignatureError)
})

/** The example in Resend's documentation, shortened. */
const answer = {
  object: 'email',
  id: '4ef9a417-02e9-4d39-ad75-9611e0fcc33c',
  to: ['delivered@resend.dev'],
  from: 'onboarding@resend.dev',
  created_at: '2026-04-03T22:13:42.674Z',
  subject: 'Hello World',
  html: 'Congrats on sending your <strong>first email</strong>!',
  text: null,
  headers: { From: 'Acme <onboarding@resend.dev>', 'mime-version': '1.0' },
  bcc: [],
  cc: [],
  received_for: ['forwarded@example.com'],
  message_id: '<111-222-333@email.example.com>',
}

it('gets an email', async () => {
  const fetch = vi.fn(async (..._: [string, RequestInit]) =>
    Response.json(answer),
  )
  vi.stubGlobal('fetch', fetch)
  expect(await resendDriver.fetchEmail(answer.id)).toEqual({
    id: answer.id,
    receivedAt: new Date(answer.created_at),
    recipients: ['delivered@resend.dev', 'forwarded@example.com'],
    from: 'onboarding@resend.dev',
    subject: 'Hello World',
    text: '',
    html: answer.html,
    messageId: answer.message_id,
    headers: new Map([
      ['from', 'Acme <onboarding@resend.dev>'],
      ['mime-version', '1.0'],
    ]),
  })
  const [url, init] = fetch.mock.calls[0]!
  expect(url).toBe(
    `https://api.resend.com/emails/receiving/${answer.id}?html_format=cid`,
  )
  expect(init.headers).toEqual({ Authorization: 'Bearer re_key' })
})

it.each([
  ['an error', () => new Response('ann@example.com', { status: 500 })],
  ['no JSON', () => new Response('ann@example.com')],
  ['another shape', () => Response.json({ from: ['ann@example.com'] })],
])('fails without quoting the email when it gets %s', async (_, respond) => {
  vi.stubGlobal('fetch', async () => respond())
  const error: unknown = await resendDriver.fetchEmail('x').catch((e) => e)
  expect(error).toBeInstanceOf(Error)
  expect(String(error)).toMatch(/^Error: Resend: /)
  expect(String(error)).not.toContain('ann@')
})
