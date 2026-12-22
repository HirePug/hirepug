import { createFileRoute } from '@tanstack/react-router'
import { isUuid } from '#/lib/schemas.ts'
import { exportCandidate } from '#/server/candidate-export.ts'
import { addAuditEntry } from '#/server/db/audit.ts'
import { getDb } from '#/server/db/client.ts'
import { requireManager } from '#/server/require-manager.ts'

/** Everything about one candidate, for owners and admins. */
export const Route = createFileRoute('/api/export/candidates/$candidateId')({
  server: {
    handlers: {
      GET: async ({ request, params: { candidateId } }) => {
        const manager = await requireManager(request)
        if (manager instanceof Response) return manager
        const { orgId, userId } = manager
        const file = isUuid(candidateId)
          ? await exportCandidate(orgId, userId, candidateId)
          : undefined
        if (!file) return new Response('Not found', { status: 404 })
        await addAuditEntry(getDb(), orgId, userId, 'candidate_exported')
        const today = new Date().toISOString().slice(0, 10)
        return new Response(file, {
          headers: {
            'Content-Type': 'application/zip',
            'Content-Disposition': `attachment; filename="candidate-${today}.zip"`,
            'Cache-Control': 'private, no-store',
          },
        })
      },
    },
  },
})
