import { afterEach, describe, expect, it, vi } from 'vitest'
import { resendDriver } from './resend.ts'

vi.mock('#/server/env.ts', () => ({
  getEnv: () => ({ RESEND_API_KEY: 're_key', EMAIL_FROM: 'Acme <a@x.com>' }),
}))
afterEach(() => vi.unstubAllGlobals())

const message = { to: 'b@x.com', subject: 'Hi', text: 'Hi', html: '<p>Hi</p>' }

it('sends the email with its calendar file and a key against doubles', async () => {
  const fetch = vi.fn(async (..._: [string, RequestInit]) => Response.json({}))
  vi.stubGlobal('fetch', fetch)
  await resendDriver.send(
    {
      ...message,
      replyTo: 'c@x.com',
      recordId: 'row-1',
      calendar: { method: 'CANCEL', content: 'BEGIN:VCALENDAR' },
    },
    'job-1',
  )
  const [url, init] = fetch.mock.calls[0]!
  expect(url).toBe('https://api.resend.com/emails')
  expect(init.headers).toMatchObject({
    Authorization: 'Bearer re_key',
    'Idempotency-Key': 'job-1',
  })
  expect(JSON.parse(String(init.body))).toEqual({
    ...message,
    from: 'Acme <a@x.com>',
    to: ['b@x.com'],
    reply_to: 'c@x.com',
    attachments: [
      {
        filename: 'interview.ics',
        content: Buffer.from('BEGIN:VCALENDAR').toString('base64'),
        content_type: 'text/calendar; charset=utf-8; method=CANCEL',
      },
    ],
  })
})

it('sends files in front of the calendar file', async () => {
  const fetch = vi.fn(async (..._: [string, RequestInit]) => Response.json({}))
  vi.stubGlobal('fetch', fetch)
  const content = Buffer.from([0x25, 0xff, 0x00])
  await resendDriver.send(
    {
      ...message,
      calendar: { method: 'REQUEST', content: 'x' },
      files: [{ name: 'Zoë.pdf', type: 'application/pdf', content }],
    },
    'job-1',
  )
  const body = JSON.parse(String(fetch.mock.calls[0]![1].body))
  expect(body.attachments).toMatchObject([
    {
      filename: 'Zoë.pdf',
      content: content.toString('base64'),
      content_type: 'application/pdf',
    },
    { filename: 'interview.ics' },
  ])
})

it('fails when Resend refuses the email', async () => {
  vi.stubGlobal('fetch', async () => new Response('bad key', { status: 401 }))
  await expect(resendDriver.send(message, 'job-1')).rejects.toMatchObject({
    message: 'bad key',
    code: 'HTTP 401',
  })
})

describe('an email with a Message-ID', () => {
  const threaded = {
    ...message,
    fromName: 'Ada Boss',
    messageId: '<2@reply.x.com>',
    inReplyTo: '<1@reply.x.com>',
    references: ['<0@reply.x.com>', '<1@reply.x.com>'],
    recordId: 'row-1',
  }
  const stub = (answer: () => Response) => {
    const fetch = vi.fn(async (..._: [string, RequestInit]) =>
      fetch.mock.calls.length === 1 ? Response.json({ id: 'e1' }) : answer(),
    )
    vi.stubGlobal('fetch', fetch)
    return fetch
  }

  it('has the headers of its thread, and gets the id that Resend gave it', async () => {
    const fetch = stub(() => Response.json({ message_id: '<real@ses.x>' }))
    expect(await resendDriver.send(threaded, 'job-1')).toBe('<real@ses.x>')
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toMatchObject({
      from: '"Ada Boss" <a@x.com>',
      headers: {
        'Message-ID': '<2@reply.x.com>',
        'In-Reply-To': '<1@reply.x.com>',
        References: '<0@reply.x.com> <1@reply.x.com>',
      },
      // Leads from an event back to our record of the email.
      tags: [{ name: 'record', value: 'row-1' }],
    })
    expect(fetch.mock.calls[1]![0]).toBe('https://api.resend.com/emails/e1')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['refuses to tell it', () => new Response('{}', { status: 401 })],
    ['has none', () => Response.json({ message_id: null })],
    ['gives nonsense', () => Response.json({ message_id: '<a>\r\nBcc: b' })],
    [
      'takes too long',
      () => {
        throw new DOMException('Timed out', 'TimeoutError')
      },
    ],
  ])('counts as sent when Resend %s', async (_, answer) => {
    const fetch = stub(answer)
    expect(await resendDriver.send(threaded, 'job-1')).toBeUndefined()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['Boss, Ada', '"Boss, Ada" <a@x.com>'],
    ['Zoë 李', '"Zoë 李" <a@x.com>'],
    [
      'A"\\ <b@x.com>\r\nBcc: c@x.com',
      '"A    b@x.com   Bcc: c@x.com" <a@x.com>',
    ],
  ])('has one sender, with the name %j', async (fromName, from) => {
    const fetch = stub(() => Response.json({}))
    await resendDriver.send({ ...threaded, fromName }, 'job-1')
    const body = JSON.parse(String(fetch.mock.calls[0]![1].body))
    expect(body.from).toBe(from)
  })
})
