/** Far more than a real event, which is a few kilobytes. */
const MAX_WEBHOOK_BYTES = 1024 * 1024

/** Passes on the body of a webhook as text, or refuses one that is too large. */
export async function receiveWebhook(
  request: Request,
  handle: (body: string, headers: Headers) => Promise<Response>,
) {
  // One buffer: a million tiny pieces kept apart take 60 times their size.
  const bytes = new Uint8Array(MAX_WEBHOOK_BYTES)
  let size = 0
  // Anyone can send one, so it is counted before the signature is checked.
  for await (const chunk of request.body ?? []) {
    // Leaving the loop also stops the reading.
    if (size + chunk.byteLength > MAX_WEBHOOK_BYTES) {
      return new Response('Body too large', { status: 413 })
    }
    bytes.set(chunk, size)
    size += chunk.byteLength
  }
  const body = new TextDecoder().decode(bytes.subarray(0, size))
  return handle(body, request.headers)
}
