import { defineServerEntry } from 'nitro'
import { MAX_RESUME_BYTES } from '#/lib/application.ts'

// Options for the web server. Requests are handled in src/server.ts.
export default defineServerEntry({
  // The largest request is an application with a resume, or an email with its
  // files. Both can have as much, plus some text.
  maxRequestBodySize: MAX_RESUME_BYTES + 1024 * 1024,
  // Bun drops a request after 10 seconds without an answer. The payment
  // provider alone can take 30.
  bun: { idleTimeout: 60 },
})
