import { useSuspenseQuery } from '@tanstack/react-query'
import { defaultStringifySearch } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { ExportLink, useIsDownloadWaiting } from '#/components/export-link.tsx'
import { DownloadIcon, WaitingIcon } from '#/components/icons.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import type { ApplicationConditions } from '#/lib/application.ts'
import { viewerQuery } from '#/lib/functions/session.ts'

/** Downloads what the filters show, on all pages. For owners and admins. */
export function ExportMenu({
  filter: { jobId, ...filter },
  label = 'Export CSV',
  loading = false,
}: {
  filter: ApplicationConditions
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
  // The same choices in another order are the same file.
  const sorted = Object.entries(
    jobId ? { ...filter, job: [jobId] } : filter,
  ).map(
    ([name, value]) =>
      [name, Array.isArray(value) ? [...value].sort() : value] as const,
  )
  const filters = new URLSearchParams(
    defaultStringifySearch(Object.fromEntries(sorted)),
  )
  const applications = useIsDownloadWaiting('applications', filters)
  const candidates = useIsDownloadWaiting('candidates', filters)
  const waiting = applications || candidates
  if (!viewer?.organization?.canManage) return null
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
      {/* Not `role="status"`: an open menu hides that from screen readers. */}
      <span aria-live="polite" className="sr-only">
        {waiting && 'Preparing your file…'}
      </span>
      <DropdownMenuTrigger asChild>
        <Button
          ref={button}
          variant="outline"
          // Not disabled, which would lose the focus. Dimmed when loading takes
          // long.
          aria-disabled={loading}
          className="h-auto min-h-12 max-w-full shrink rounded-3xl py-1.5 pl-4 text-left whitespace-normal transition aria-disabled:opacity-50 aria-disabled:delay-300"
        >
          {waiting ? <WaitingIcon /> : <DownloadIcon />}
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
