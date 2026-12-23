import { createFileRoute } from '@tanstack/react-router'
import { VERSION } from '#/lib/version.ts'

export const Route = createFileRoute('/api/version')({
  server: {
    handlers: {
      GET: () => Response.json({ version: VERSION }),
    },
  },
})
