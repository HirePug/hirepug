import { useSuspenseQuery } from '@tanstack/react-query'
import { useState } from 'react'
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
  loading = false,
}: {
  filter: ApplicationFilter
  jobId?: string
  /** Of the job's table. */
  tab?: string
  label?: string
  /** The filter and the label are still those of the list before. */
  loading?: boolean
}) {
  const [open, setOpen] = useState(false)
  // Its links have the filter before. It does not open again by itself.
  if (loading && open) setOpen(false)
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  if (!viewer?.organization?.canManage) return null
  const filters = new URLSearchParams({ q, stage, status })
  if (jobId) filters.set('job', jobId)
  if (tab) filters.set('tab', tab)
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => setOpen(next && !loading)}
    >
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          // Not disabled, which would lose the focus. Dimmed when loading takes
          // long.
          aria-disabled={loading}
          className="h-auto min-h-12 max-w-full shrink rounded-3xl py-1.5 pl-4 text-left whitespace-normal transition aria-disabled:opacity-50 aria-disabled:delay-300"
        >
          <DownloadIcon />
          <span className="min-w-0">{label}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        // While it fades out, its items would still download. Enter is a click too.
        onClickCapture={(event) => {
          if (open) return
          event.preventDefault()
          event.stopPropagation()
        }}
      >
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
