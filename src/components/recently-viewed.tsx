import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { Link, useMatches } from '@tanstack/react-router'
import { useEffect, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import { CandidateAvatar } from '#/components/candidate-avatar.tsx'
import { JobsIcon } from '#/components/icons.tsx'
import { recentlyViewedQuery } from '#/lib/functions/search.ts'
import { viewerQuery } from '#/lib/functions/session.ts'
import { jobStatuses } from '#/lib/jobs.ts'
import { readViewed, rememberViewed, viewedAt } from '#/lib/recently-viewed.ts'

/** Others can use the same browser, and one person several organizations. */
function useStorageKey() {
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  return `hirepug:recently-viewed:${viewer?.organization?.id}:${viewer?.user.id}`
}

/** Remembers which people and jobs are viewed, on whichever page this is. */
export function RememberViewed() {
  const key = useStorageKey()
  // Only once it is there: not while it loads, or when it is not found.
  const pathname = useMatches({
    select: (matches) => {
      const page = matches.at(-1)
      return page?.status === 'success' ? page.pathname : ''
    },
  })
  const last = useRef('')
  useEffect(() => {
    // Someone else signed in from another tab. They did not open this page.
    if (pathname === last.current) return
    last.current = pathname
    const viewed = viewedAt(pathname)
    if (viewed) rememberViewed(key, viewed)
  }, [key, pathname])
  return null
}

/** How high the section was when Home was left, and whose it was.
 * shortcut: forgotten by a reload of the page after Home, keep it in
 * sessionStorage if Back must find the place then too. */
let left = { key: '', height: 0 }

/** The last part of Home, only in the browser. Not there without anything to
 * show. */
export function RecentlyViewed() {
  const key = useStorageKey()
  const viewed = useMemo(() => readViewed(key), [key])
  const { data: rows, isLoading } = useQuery({
    ...recentlyViewedQuery(key, viewed),
    enabled: viewed.length > 0,
  })
  // Room for it, so that Back finds the old place.
  if (isLoading && left.key === key) {
    return <div style={{ height: left.height }} />
  }
  if (!rows?.length) return null
  return (
    <section
      ref={(section) => () => {
        if (section) left = { key, height: section.offsetHeight }
      }}
      aria-labelledby="recently-viewed"
      className="flex flex-col gap-4 pt-2"
    >
      <h2
        id="recently-viewed"
        className="text-[22px] font-bold tracking-[-0.015em]"
      >
        Recently viewed
      </h2>
      <ul className="border-t-[1.5px] border-foreground">
        {rows.map((row) => (
          <li key={row.id} className="border-border not-first:border-t">
            {row.page === 'applications' ? (
              <Link
                to="/dashboard/applications/$applicationId"
                params={{ applicationId: row.id }}
                className={rowClass}
              >
                <CandidateAvatar id={row.candidateId} />
                <Text title={row.name}>{row.jobTitle}</Text>
              </Link>
            ) : row.page === 'candidates' ? (
              <Link
                to="/dashboard/candidates/$candidateId"
                params={{ candidateId: row.id }}
                className={rowClass}
              >
                <CandidateAvatar id={row.id} />
                <Text title={row.name}>All applications</Text>
              </Link>
            ) : (
              <Link
                to={`/dashboard/jobs/$jobId/${row.page}`}
                params={{ jobId: row.id }}
                className={rowClass}
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-tint-strong text-link">
                  <JobsIcon className="size-5" />
                </span>
                <Text title={row.title}>{jobStatuses[row.status]}</Text>
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

const rowClass =
  'group flex min-h-[68px] items-center gap-3.5 py-2 focus-visible:-outline-offset-3'

function Text({ title, children }: { title: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-col gap-px">
      <span className="text-[17px] font-semibold wrap-anywhere group-hover:text-primary">
        {title}
      </span>
      <span className="text-sm wrap-anywhere text-muted-foreground">
        {children}
      </span>
    </span>
  )
}
