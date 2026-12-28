/** Far more than a real event, which is a few kilobytes. */
const MAX_WEBHOOK_BYTES = 1024 * 1024

/** Passes on the body of a webhook as text, or refuses one that is too large. */
export async function receiveWebhook(
  request: Request,
  handle: (body: string, headers: Headers) => Promise<Response>,
) {
  const decoder = new TextDecoder()
  let size = 0
  let body = ''
  // Anyone can send one, so it is counted before the signature is checked.
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength
    // Leaving the loop also stops the reading.
    if (size > MAX_WEBHOOK_BYTES) {
      return new Response('Body too large', { status: 413 })
    }
    body += decoder.decode(chunk, { stream: true })
  }
  return handle(body + decoder.decode(), request.headers)
}
