import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { applicationStatuses, applicationTabSchema } from '#/lib/application.ts'
import { keysOf } from '#/lib/jobs.ts'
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
        return new Response(parts.join(''), { headers })
      },
    },
  },
})
