import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { receiveWebhook } from './webhook-body.ts'

const MEGABYTE = 1024 * 1024
const CREEM = '/api/webhooks/creem'
const RESEND = '/api/webhooks/resend'

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** The web server, not `Request`, is what adds the size a sender states. */
const post = (body: string, size?: number) =>
  new Request(`http://localhost${CREEM}?from=sender`, {
    method: 'POST',
    headers: {
      'x-signature': 'abc',
      ...(size !== undefined && { 'content-length': String(size) }),
    },
    body,
  })

const handler = () =>
  vi.fn(async (_body: string, _headers: Headers) => new Response('Handled'))

it.each([
  ['without a stated size', undefined, 411, 'Size not stated'],
  ['of more than 1 MB', MEGABYTE + 1, 413, 'Body too large'],
])('refuses a body %s without reading it', async (_, size, status, text) => {
  const handle = handler()
  const request = post('{}', size)
  const response = await receiveWebhook(CREEM, request, handle)
  expect(response.status).toBe(status)
  expect(await response.text()).toBe(text)
  expect(handle).not.toHaveBeenCalled()
  expect(request.bodyUsed).toBe(false)
})

it('passes on the exact text and the headers', async () => {
  const text = '{"name":"Zoë 😀 日本"}'
  const handle = handler()
  const request = post(text, Buffer.byteLength(text))
  const response = await receiveWebhook(CREEM, request, handle)
  expect(await response.text()).toBe('Handled')
  expect(handle).toHaveBeenCalledExactlyOnceWith(text, request.headers)
  expect(console.warn).not.toHaveBeenCalled()
})

it('passes on a body of exactly 1 MB, and an empty one', async () => {
  const handle = handler()
  const largest = 'a'.repeat(MEGABYTE)
  await receiveWebhook(CREEM, post(largest, MEGABYTE), handle)
  await receiveWebhook(CREEM, post('', 0), handle)
  expect(handle.mock.calls.map(([body]) => body.length)).toEqual([MEGABYTE, 0])
})

it('logs a body without a stated size once a minute for each address', async () => {
  // Later than what the other tests logged.
  vi.useFakeTimers({ now: Date.now() + 60_000 })
  const refuse = (address: string) =>
    receiveWebhook(address, post('{"secret":1}'), handler())
  const line = '[webhook] refused an event without a stated size:'

  await refuse(CREEM)
  await refuse(RESEND)
  vi.advanceTimersByTime(59_999)
  await refuse(CREEM)
  expect(vi.mocked(console.warn).mock.calls).toEqual([
    [`${line} ${CREEM}`],
    [`${line} ${RESEND}`],
  ])

  vi.advanceTimersByTime(1)
  await refuse(CREEM)
  expect(vi.mocked(console.warn).mock.calls.slice(2)).toEqual([
    [`${line} ${CREEM}`],
  ])
})
