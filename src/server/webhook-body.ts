/** Far more than a real event, which is a few kilobytes. */
const MAX_WEBHOOK_BYTES = 1024 * 1024

/** When a refusal was last logged, by address. */
const logged = new Map<string, number>()

/**
 * Passes on the body of a webhook as text. Anyone can send one, so a body that
 * is too large, or does not state its size, is refused before it is read:
 * one in tiny pieces takes far more memory than its size.
 */
export async function receiveWebhook(
  // Not from the request, which can spell it in many ways.
  address: string,
  request: Request,
  handle: (body: string, headers: Headers) => Promise<Response>,
) {
  // The web server never reads more than this, and refuses an invalid one.
  const size = request.headers.get('content-length')
  if (!size) {
    if (Date.now() - (logged.get(address) ?? 0) >= 60_000) {
      logged.set(address, Date.now())
      console.warn(
        `[webhook] refused an event without a stated size: ${address}`,
      )
    }
    return new Response('Size not stated', { status: 411 })
  }
  if (Number(size) > MAX_WEBHOOK_BYTES) {
    return new Response('Body too large', { status: 413 })
  }
  return handle(await request.text(), request.headers)
}
