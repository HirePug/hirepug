import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { applicationStatuses, applicationTabSchema } from '#/lib/application.ts'
import { keysOf } from '#/lib/jobs.ts'
import { addAuditEntry } from '#/server/db/audit.ts'
import { getDb } from '#/server/db/client.ts'
import { listApplications } from '#/server/db/applications.ts'
import {
  countExportedCandidates,
  exportApplications,
  exportCandidates,
} from '#/server/db/exports.ts'
import { findJob } from '#/server/db/jobs.ts'
import { logError } from '#/server/log-error.ts'
import { requireManager } from '#/server/require-manager.ts'

const kinds = {
  candidates: exportCandidates,
  applications: exportApplications,
}

// Unlike on the page, a wrong filter is an error. Ignoring it would export
// more people than asked for.
const filterSchema = z.object({
  q: z.string().max(200).default(''),
  stage: z.string().max(60).default(''),
  status: z.enum(['', ...keysOf(applicationStatuses)]).default(''),
  job: z.uuid().optional(),
  tab: applicationTabSchema.optional(),
  tag: z.uuid().optional(),
})

/** Sends text as it is made, and stops making it when the download stops. */
function stream(parts: AsyncGenerator<string>) {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await parts.next()
        if (done) controller.close()
        else controller.enqueue(encoder.encode(value))
      } catch (error) {
        logError('[export]', error)
        // The browser shows a failed download, not a file that looks complete.
        controller.error(new Error('The export failed.'))
      }
    },
    async cancel() {
      await parts.return(undefined)
    },
  })
}

async function* withByteOrderMark(parts: AsyncGenerator<string>) {
  // Without it, Excel shows "é" as "Ã©".
  yield '\uFEFF'
  yield* parts
}

/** CSV files for owners and admins, with the filters of the candidates page or
 * a tab of a job's table. */
export const Route = createFileRoute('/api/export/$kind')({
  server: {
    handlers: {
      GET: async ({ request, params: { kind } }) => {
        const manager = await requireManager(request)
        if (manager instanceof Response) return manager
        const { orgId, userId } = manager
        if (kind !== 'candidates' && kind !== 'applications') {
          return new Response('Not found', { status: 404 })
        }
        const filter = filterSchema.safeParse(
          Object.fromEntries(new URL(request.url).searchParams),
        )
        if (!filter.success) {
          return new Response('These filters are not valid.', { status: 400 })
        }

        const { job, ...others } = filter.data
        const conditions = { ...others, jobId: job }
        // The same rows the file gets, counted for the audit log.
        const count =
          kind === 'candidates'
            ? await countExportedCandidates(manager, conditions)
            : (
                await listApplications(manager, {
                  ...conditions,
                  page: 1,
                  size: 1,
                })
              ).exported
        await addAuditEntry(getDb(), orgId, userId, 'csv_exported', {
          kind,
          count,
          job: job && (await findJob(manager, job))?.title,
          // Not the filters themselves: a search is often someone's name.
          filtered: Object.values(others).some(Boolean),
        })
        const parts = kinds[kind](manager, conditions)
        const today = new Date().toISOString().slice(0, 10)
        return new Response(stream(withByteOrderMark(parts)), {
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="${kind}-${today}.csv"`,
            'Cache-Control': 'private, no-store',
          },
        })
      },
    },
  },
})
