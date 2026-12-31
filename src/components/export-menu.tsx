import { useSuspenseQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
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
  tag,
  label = 'Export CSV',
  loading = false,
}: {
  filter: ApplicationFilter
  jobId?: string
  /** Of the job's table. */
  tab?: string
  /** Of the candidates page. */
  tag?: string
  label?: string
  /** The filter and the label are still those of the list before. */
  loading?: boolean
}) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const [align, setAlign] = useState<'start' | 'end'>('end')
  // Its links have the filter before. It neither opens then, nor by itself after.
  if (loading && open) setOpen(false)
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  if (!viewer?.organization?.canManage) return null
  const filters = new URLSearchParams({ q, stage, status })
  if (jobId) filters.set('job', jobId)
  if (tab) filters.set('tab', tab)
  if (tag) filters.set('tag', tag)
  /** The button is at the left or at the right of the page. */
  const place = () => {
    const box = button.current?.getBoundingClientRect()
    const page = button.current?.closest('main')?.getBoundingClientRect()
    if (!box || !page) return
    setAlign(box.left - page.left <= page.right - box.right ? 'start' : 'end')
  }
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next) place()
        setOpen(next)
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={button}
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
      <DropdownMenuContent align={align} className="max-w-[calc(100vw-1rem)]">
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
