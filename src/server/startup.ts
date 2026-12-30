import { definePlugin } from 'nitro'
import { getPool } from '#/server/db/client.ts'
import { getEnv } from '#/server/env.ts'
import { startBoss, stopBoss } from '#/server/jobs/boss.ts'
import { withoutQuery } from '#/server/log-error.ts'

/** Whether the other side closed the connection before it had an answer. Bun
 * has no code for it, and HirePug's own calls can fail with an AbortError. */
const isClosedConnection = (error: unknown) =>
  error instanceof DOMException &&
  error.name === 'AbortError' &&
  error.message === 'The connection was closed.'

/** Whether the body was too large. Bun throws this as an AbortError, and also
 * as an ordinary error. */
const isBodyTooLarge = (error: unknown) =>
  error instanceof Error &&
  error.message === 'Request body exceeded maxRequestBodySize'

const isCausedByVisitor = (error: unknown) =>
  isClosedConnection(error) || isBodyTooLarge(error)

/** Anyone can break off a request or send too much, as often as they like, and
 * the libraries log those errors themselves. So they are left out here, for
 * every address. The libraries log failed queries too, so their values are left
 * out as well. */
export function filterErrors() {
  const log = console.error
  console.error = (...args: Array<unknown>) => {
    const isIgnored = args.some(
      (arg) =>
        isCausedByVisitor(arg) ||
        (arg instanceof Error && isCausedByVisitor(arg.cause)),
    )
    if (!isIgnored) log(...args.map(withoutQuery))
  }
}

// Nitro runs plugins once when the server process starts, but does not wait
// for them, and it logs uncaught errors instead of exiting.
export default definePlugin((nitroApp) => {
  filterErrors()
  getEnv()

  startBoss().catch((error: unknown) => {
    console.error('[worker] failed to start:', error)
    process.exit(1)
  })

  // `close` waits for open requests, so stop taking jobs at once. Otherwise a
  // job could start late and be killed halfway by the host's time limit.
  nitroApp.hooks.hook('shutdown', ({ waitUntil }) => waitUntil(stopBoss()))
  nitroApp.hooks.hook('close', async () => {
    await stopBoss()
    await getPool().end()
  })
})
