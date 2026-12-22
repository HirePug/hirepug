import { afterEach, expect, it, vi } from 'vitest'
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

it('fails when Resend refuses the email', async () => {
  vi.stubGlobal('fetch', async () => new Response('bad key', { status: 401 }))
  await expect(resendDriver.send(message, 'job-1')).rejects.toMatchObject({
    message: 'bad key',
    code: 'HTTP 401',
  })
})
