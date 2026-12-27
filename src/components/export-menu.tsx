import { useSuspenseQuery } from '@tanstack/react-query'
import { ExportLink } from '#/components/export-link.tsx'
import { DownloadIcon } from '#/components/icons.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import type { ApplicationFilter } from '#/lib/application.ts'
import { viewerQuery } from '#/lib/functions/session.ts'

/** Downloads what the filters show, on all pages. For owners and admins. */
export function ExportMenu({
  filter: { q, stage, status },
  jobId,
  tab,
  label = 'Export CSV',
}: {
  filter: ApplicationFilter
  jobId?: string
  /** Of the job's table. */
  tab?: string
  label?: string
}) {
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  if (!viewer?.organization?.canManage) return null
  const filters = new URLSearchParams({ q, stage, status })
  if (jobId) filters.set('job', jobId)
  if (tab) filters.set('tab', tab)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className="pl-4">
          <DownloadIcon />
          {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem asChild>
          <ExportLink path="applications" filters={filters}>
            Applications
          </ExportLink>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <ExportLink path="candidates" filters={filters}>
            Candidates, without their applications
          </ExportLink>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
