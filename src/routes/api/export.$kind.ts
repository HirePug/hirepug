import { createFileRoute, defaultParseSearch } from '@tanstack/react-router'
import type { ServerRequest } from 'nitro/types'
import {
  applicationTabSchema,
  exportFilterSchema,
  isFiltered,
} from '#/lib/application.ts'
import { interviewSchema } from '#/lib/interviews.ts'
import { sayStarted } from '#/lib/page-organization.ts'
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

const filterSchema = exportFilterSchema.extend({
  tab: applicationTabSchema.optional(),
  timeZone: interviewSchema.shape.timeZone.optional(),
})

/** Until when Bun keeps the connection of a request without any answer. */
function setIdleTimeout(request: ServerRequest, seconds: number) {
  // Not in development, where the server is another one.
  request.runtime?.bun?.server.timeout(request, seconds)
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
          defaultParseSearch(new URL(request.url).search),
        )
        if (!filter.success) {
          return new Response('These filters are not valid.', { status: 400 })
        }

        // Making the file can take minutes, longer than Bun can count. The page
        // gives up after 10.
        setIdleTimeout(request, 0)
        // One job is what the file is about, also from the candidates page.
        const { job: jobs, ...rest } = filter.data
        const job = jobs.length === 1 ? jobs[0] : undefined
        const others = job ? rest : filter.data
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
          filtered: isFiltered(others),
        })
        // Without it, Excel shows "é" as "Ã©".
        const parts = ['\uFEFF']
        // All of it before the answer starts: from then on, the page lets its
        // person delete the organization.
        try {
          for await (const part of kinds[kind](manager, conditions))
            parts.push(part)
        } catch (error) {
          logError('[export]', error)
          return new Response('The export failed.', { status: 500 })
        }
        const today = new Date().toISOString().slice(0, 10)
        const headers = new Headers({
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${kind}-${today}.csv"`,
          'Cache-Control': 'private, no-store',
        })
        sayStarted(headers, request)
        // As in server.ts, or a browser that stops reading keeps it all in memory.
        setIdleTimeout(request, 60)
        return new Response(parts.join(''), { headers })
      },
    },
  },
})
