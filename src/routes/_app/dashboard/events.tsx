import { useInfiniteQuery, useSuspenseQuery } from '@tanstack/react-query'
import {
  Link,
  createFileRoute,
  stripSearchParams,
  useHydrated,
} from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { toast } from 'sonner'
import { errorMessage } from '#/components/form.tsx'
import {
  InterviewDay,
  InterviewRow,
  RsvpBadges,
  useNow,
  useZone,
} from '#/components/interview-row.tsx'
import { EmptyState, LoadingPart, PageTitle } from '#/components/page.tsx'
import { Segmented } from '#/components/segmented.tsx'
import { ignoreDoubleClick } from '#/components/stage-change.tsx'
import { TimeZoneNote } from '#/components/time.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import { eventsQuery } from '#/lib/functions/applications.ts'
import { jobsOverviewQuery } from '#/lib/functions/home.ts'
import { interviewStatuses } from '#/lib/interviews.ts'
import { eventViewSchema, groupByDay } from '#/lib/schedule.ts'
import type { EventView } from '#/lib/schedule.ts'

export const Route = createFileRoute('/_app/dashboard/events')({
  validateSearch: eventViewSchema,
  search: {
    middlewares: [stripSearchParams({ when: 'upcoming', who: 'mine' })],
  },
  loaderDeps: ({ search }) => search,
  loader: async ({ context: { queryClient }, deps, cause }) => {
    // The open page loads another view itself: waiting here would leave the rows
    // of the one before, and then replace the switches too.
    if (cause === 'stay') return
    await Promise.all([
      queryClient.ensureInfiniteQueryData(eventsQuery(deps)),
      queryClient.ensureQueryData(jobsOverviewQuery),
    ])
  },
  head: () => ({ meta: [{ title: 'Events · HirePug' }] }),
  component: Events,
})

function Events() {
  const view = Route.useSearch()
  const navigate = Route.useNavigate()
  const hydrated = useHydrated()
  const change = (changes: Partial<EventView>) =>
    void navigate({ search: (previous) => ({ ...previous, ...changes }) })
  return (
    <>
      <PageTitle>Events</PageTitle>
      <div className="flex flex-wrap gap-3">
        <Segmented
          label="When"
          options={[
            { value: 'upcoming', label: 'Upcoming' },
            { value: 'past', label: 'Past' },
          ]}
          value={view.when}
          // A press from before the page is ready would be lost.
          disabled={!hydrated}
          onChange={(when) => change({ when })}
        />
        <Segmented
          label="Whose"
          options={[
            { value: 'mine', label: 'Mine' },
            { value: 'all', label: 'All' },
          ]}
          value={view.who}
          disabled={!hydrated}
          onChange={(who) => change({ who })}
        />
      </div>
      <List key={`${view.when} ${view.who}`} {...view} />
    </>
  )
}

const emptyTexts = {
  upcoming: {
    title: 'No interviews coming up',
    mine: 'Interviews where you are an interviewer show up here.',
    all: 'Interviews for jobs whose candidates you can see show up here.',
  },
  past: {
    title: 'No past interviews',
    mine: 'Interviews where you were an interviewer show up here once they are over.',
    all: 'Interviews show up here once they are over.',
  },
}

function List({ when, who }: EventView) {
  const { data, hasNextPage, fetchNextPage } = useInfiniteQuery({
    ...eventsQuery({ when, who }),
    // The page for errors, when there is nothing to show.
    throwOnError: (_error, { state }) => state.data === undefined,
  })
  const { data: overview } = useSuspenseQuery(jobsOverviewQuery)
  const now = useNow()
  const { hydrated, zone, className } = useZone()
  const [busy, setBusy] = useState(false)
  const [added, setAdded] = useState<{
    ids: string[]
    click: MouseEvent
    button: Element
  }>()
  const failed = useRef<string | number>('')
  // It says nothing about another view.
  useEffect(() => () => void toast.dismiss(failed.current), [])
  // The first one that was added gets the focus, unless someone has gone on.
  useLayoutEffect(() => {
    if (!added) return
    const rows = added.ids.flatMap((id) => document.getElementById(id) ?? [])
    ignoreDoubleClick(added.click, rows)
    const { activeElement } = document
    if (activeElement === document.body || activeElement === added.button)
      rows[0]?.querySelector('a')?.focus({ preventScroll: true })
  }, [added])

  if (!data) return <LoadingPart />

  const showMore = async (click: MouseEvent) => {
    if (busy) return
    const { currentTarget: button } = click
    const shown = data.pages.length
    setBusy(true)
    toast.dismiss(failed.current)
    let result = await fetchNextPage({ cancelRefetch: false })
    // It may have waited for a reload instead, or a reload took its place.
    while (result.hasNextPage && (result.data?.pages.length ?? 0) <= shown) {
      if (result.isError) break
      result = await fetchNextPage({ cancelRefetch: false })
    }
    setBusy(false)
    if (!result.isError) {
      const ids = result.data?.pages[shown]?.items.map(({ id }) => id) ?? []
      setAdded({ ids, click, button })
    }
    // Nobody waits for it on another page.
    else if (button.isConnected)
      failed.current = toast.error(errorMessage(result.error))
  }

  const interviews = data.pages.flatMap(({ items }) => items)
  if (interviews.length === 0) {
    return (
      <EmptyState
        title={emptyTexts[when].title}
        action={
          when === 'upcoming' &&
          overview.plansInterviews && (
            <Button asChild>
              <Link to="/dashboard/candidates">
                Choose someone to interview
              </Link>
            </Button>
          )
        }
      >
        {emptyTexts[when][who]}
      </EmptyState>
    )
  }
  return (
    <div className={`flex flex-col items-start gap-4 ${className}`}>
      <TimeZoneNote />
      <div className="w-full">
        {groupByDay(interviews, zone, now).map((day) => (
          <InterviewDay key={day.day} name={day.name} date={day.fullDate}>
            {day.interviews.map((interview) => (
              <InterviewRow
                key={interview.id}
                interview={interview}
                zone={zone}
                withPlace={when === 'upcoming'}
              >
                <div className="flex min-w-0 flex-[0_1_230px] flex-col items-start gap-1 text-[15px] max-sm:basis-full">
                  <span className="wrap-anywhere">
                    With {interview.interviewers.join(', ') || 'nobody'}
                  </span>
                  <span className="flex flex-wrap gap-1.5 empty:hidden">
                    {interview.status === 'completed' && (
                      <Badge variant="outline">
                        {interviewStatuses.completed}
                      </Badge>
                    )}
                    <RsvpBadges
                      interview={interview}
                      isOpen={when === 'upcoming'}
                    />
                  </span>
                </div>
              </InterviewRow>
            ))}
          </InterviewDay>
        ))}
      </div>
      {hasNextPage && (
        <Button
          variant="secondary"
          size="sm"
          disabled={!hydrated}
          // Not disabled while it asks, which would lose the focus.
          aria-disabled={busy}
          className="transition aria-disabled:opacity-50 aria-disabled:delay-300"
          onClick={showMore}
        >
          Show more
        </Button>
      )}
    </div>
  )
}
