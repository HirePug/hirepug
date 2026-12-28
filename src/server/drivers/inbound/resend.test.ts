import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_RESUME_BYTES } from '#/lib/application.ts'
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
  attachments: [
    {
      id: '2a0c9ce0-3112-4728-976e-47ddcd16a318',
      filename: 'avatar.png',
      content_type: 'image/png',
      content_disposition: 'inline',
      content_id: 'img001',
      size: 4096,
    },
    { id: 'no-name', filename: null, content_type: null, size: null },
  ],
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
    attachments: [
      {
        id: '2a0c9ce0-3112-4728-976e-47ddcd16a318',
        name: 'avatar.png',
        type: 'image/png',
        size: 4096,
      },
      { id: 'no-name', name: '', type: '', size: 0 },
    ],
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

describe('a file', () => {
  const link = 'https://cdn.resend.app/e/attachments/f?signature=secret'
  /** Answers with the link, and then with the file. */
  function stub(file: () => Response, answerOfApi = { download_url: link }) {
    const fetch = vi.fn(async (..._: [string, RequestInit]) =>
      fetch.mock.calls.length === 1 ? Response.json(answerOfApi) : file(),
    )
    vi.stubGlobal('fetch', fetch)
    return fetch
  }

  it('is downloaded without the key', async () => {
    const fetch = stub(() => new Response('%PDF-'))
    expect(await resendDriver.fetchFile('e', 'f')).toEqual(Buffer.from('%PDF-'))
    const [[url, init], [fileUrl, fileInit]] = fetch.mock.calls as [
      [string, RequestInit],
      [string, RequestInit],
    ]
    expect(url).toBe('https://api.resend.com/emails/receiving/e/attachments/f')
    expect(init.headers).toEqual({ Authorization: 'Bearer re_key' })
    expect(fileUrl).toBe(link)
    expect(fileInit.headers).toBeUndefined()
  })

  it('may be empty', async () => {
    stub(() => new Response(null))
    expect(await resendDriver.fetchFile('e', 'f')).toEqual(Buffer.alloc(0))
  })

  it('is not read to the end when it is too large', async () => {
    const megabyte = new Uint8Array(1024 * 1024)
    let sent = 0
    const canceled = vi.fn()
    const endless = (limit: number) => () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            if (sent === limit) return controller.close()
            sent += megabyte.byteLength
            controller.enqueue(megabyte)
          },
          cancel: canceled,
        }),
      )
    stub(endless(MAX_RESUME_BYTES))
    expect(await resendDriver.fetchFile('e', 'f')).toHaveLength(
      MAX_RESUME_BYTES,
    )
    expect(canceled).not.toHaveBeenCalled()
    sent = 0
    stub(endless(Infinity))
    expect(await resendDriver.fetchFile('e', 'f')).toBeUndefined()
    expect(canceled).toHaveBeenCalled()
    expect(sent).toBeLessThan(2 * MAX_RESUME_BYTES)
  })

  it.each([
    ['is gone', () => new Response('x', { status: 404 }), link],
    [
      'cannot be reached',
      () => {
        throw Object.assign(new TypeError(`fetch ${link}`), { path: link })
      },
      link,
    ],
    ['has a link of another kind', () => new Response('x'), 'http://x.com/f'],
  ])('fails without its link when it %s', async (_, file, download_url) => {
    stub(file, { download_url })
    const error: unknown = await resendDriver
      .fetchFile('e', 'f')
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect(Bun.inspect(error)).toContain('Resend: no file')
    expect(Bun.inspect(error)).not.toMatch(/https?:|signature/)
  })
})

describe('an email that did not arrive', () => {
  const record = 'b0fdb3a5-9a4e-4bf4-a3c8-2f8f1d2f3c11'
  const read = (type: string, tags: unknown) => {
    // The examples in Resend's documentation, shortened.
    const text = JSON.stringify({
      type,
      created_at: '2026-11-22T23:41:12.126Z',
      data: {
        email_id: '56761188-7520-42d8-8898-ff6fc54ce618',
        to: ['delivered@resend.dev'],
        tags,
      },
    })
    const key = Buffer.from(secret.replace('whsec_', ''), 'base64')
    const digest = createHmac('sha256', key)
      .update(`msg_1.${timestamp}.${text}`)
      .digest('base64')
    return parse(
      { ...signed, 'svix-id': 'msg_1', 'svix-signature': `v1,${digest}` },
      text,
    )()
  }

  it.each(['email.bounced', 'email.suppressed', 'email.failed'])(
    'is named by the tag of %s',
    (type) => {
      expect(read(type, { record, category: 'x' })).toEqual({
        type: 'undelivered',
        recordId: record,
      })
      for (const tags of [undefined, null, {}, { record: 'x' }, { record: 1 }])
        expect(read(type, tags)).toBeUndefined()
    },
  )

  it('is not one with another event', () => {
    for (const type of ['email.sent', 'email.delivered', 'email.complained'])
      expect(read(type, { record })).toBeUndefined()
  })
})
