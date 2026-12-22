import { createFileRoute } from '@tanstack/react-router'
import { getHealth } from '#/server/health.ts'

export const Route = createFileRoute('/api/health')({
  server: {
    handlers: {
      GET: async () => {
        const health = await getHealth()
        return Response.json(health, {
          status: health.status === 'ok' ? 200 : 503,
          headers: { 'Cache-Control': 'no-store' },
        })
      },
    },
  },
})
