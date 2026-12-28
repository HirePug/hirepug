import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { receiveWebhook } from './webhook-body.ts'

const MEGABYTE = 1024 * 1024

const post = (body: BodyInit) =>
  new Request('http://localhost/api/webhooks/creem', {
    method: 'POST',
    headers: { 'x-signature': 'abc' },
    body,
    // Needed for a stream, and unknown to the types.
    ...{ duplex: 'half' },
  })

const handler = () =>
  vi.fn(async (body: string, headers: Headers) =>
    Response.json([body.length, headers.get('x-signature')]),
  )

it('passes on a body of exactly 1 MB, and no byte more', async () => {
  const handle = handler()
  const largest = await receiveWebhook(
    post(new Uint8Array(MEGABYTE).fill(97)),
    handle,
  )
  expect(await largest.json()).toEqual([MEGABYTE, 'abc'])

  const larger = await receiveWebhook(
    post(new Uint8Array(MEGABYTE + 1)),
    handle,
  )
  expect(larger.status).toBe(413)
  // Half as many characters as bytes.
  const accents = await receiveWebhook(
    post('é'.repeat(MEGABYTE / 2 + 1)),
    handle,
  )
  expect(accents.status).toBe(413)
  expect(handle).toHaveBeenCalledTimes(1)
})

it('stops reading a body without an end', async () => {
  const handle = handler()
  const cancel = vi.fn()
  let sent = 0
  const response = await receiveWebhook(
    post(
      new ReadableStream({
        pull(controller) {
          sent += 64 * 1024
          controller.enqueue(new Uint8Array(64 * 1024))
        },
        cancel,
      }),
    ),
    handle,
  )
  expect(response.status).toBe(413)
  expect(handle).not.toHaveBeenCalled()
  expect(cancel).toHaveBeenCalledOnce()
  expect(sent).toBeLessThan(1.5 * MEGABYTE)
})

it('keeps characters that arrive in two pieces', async () => {
  const text = '{"name":"Zoë 😀 日本"}'
  const handle = handler()
  await receiveWebhook(
    post(
      new ReadableStream({
        start(controller) {
          // Every character of several bytes is split.
          for (const byte of new TextEncoder().encode(text)) {
            controller.enqueue(Uint8Array.of(byte))
          }
          controller.close()
        },
      }),
    ),
    handle,
  )
  expect(handle.mock.calls[0]?.[0]).toBe(text)
})

it('holds little more than the size of a body in tiny pieces', async () => {
  // Without it, garbage that is not yet collected counts too.
  setFlagsFromString('--expose-gc')
  const gc: () => void = runInNewContext('gc')
  const handle = handler()
  let sent = 0
  let held = Infinity
  gc()
  const before = process.memoryUsage().heapUsed
  await receiveWebhook(
    post(
      new ReadableStream({
        pull(controller) {
          if (sent++ < MEGABYTE) return controller.enqueue(Uint8Array.of(97))
          gc()
          held = process.memoryUsage().heapUsed - before
          controller.close()
        },
      }),
    ),
    handle,
  )
  expect(handle.mock.calls[0]?.[0]).toHaveLength(MEGABYTE)
  expect(held).toBeLessThan(8 * MEGABYTE)
})

it('passes on an empty body', async () => {
  const handle = handler()
  await receiveWebhook(post(''), handle)
  expect(handle.mock.calls[0]?.[0]).toBe('')
})
