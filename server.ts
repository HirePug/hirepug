import { defineServerEntry } from 'nitro'
import { MAX_RESUME_BYTES } from '#/lib/application.ts'

// Options for the web server. Requests are handled in src/server.ts.
export default defineServerEntry({
  // The largest request is an application: a resume plus some text.
  maxRequestBodySize: MAX_RESUME_BYTES + 1024 * 1024,
})
