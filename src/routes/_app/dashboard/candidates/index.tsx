import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import {
  Link,
  createFileRoute,
  redirect,
  stripSearchParams,
  useRouter,
  useRouterState,
} from '@tanstack/react-router'
import { cn } from 'cn'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { z } from 'zod'
import {
  ApplicationFilters,
  ApplicationRows,
  FilterSelect,
  searchId,
} from '#/components/application-table.tsx'
import { ExportMenu } from '#/components/export-menu.tsx'
import { EmptyState, PageHeader } from '#/components/page.tsx'
import {
  TableChangeNote,
  ignoreDoubleClick,
  nameId,
  useStageChanges,
} from '#/components/stage-change.tsx'
import { Button } from '#/components/ui/button.tsx'
import { applicationFilterSchema } from '#/lib/application.ts'
import { MAX_SHOWN, applicationSorts } from '#/lib/application-sort.ts'
import {
  applicationsQuery,
  jobStagesQuery,
} from '#/lib/functions/applications.ts'
import {
  countEmailsToReview,
  emailsToReviewCountQuery,
} from '#/lib/functions/emails.ts'
import { switchForAddress, viewerQuery } from '#/lib/functions/session.ts'
import { tagsQuery } from '#/lib/functions/tags.ts'

/** How many rows come first, and how many more each "Show more" adds. */
const STEP = 20

/**
 * "Loading…" comes after 0.3 seconds when the page opens, and goes as soon as
 * the page is ready.
 */
const opening = { pendingMs: 300, pendingMinMs: 0 }

const defaults = {
  q: '',
  stage: '',
  status: '',
  page: 1,
  job: '',
  tag: '',
  sort: 'applied',
  dir: 'desc',
  shown: STEP,
} as const

export const Route = createFileRoute('/_app/dashboard/candidates/')({
  validateSearch: applicationFilterSchema.extend({
    job: z
      .union([z.literal(''), z.uuid()])
      .default('')
      .catch(''),
    tag: z
      .union([z.literal(''), z.uuid()])
      .default('')
      .catch(''),
    sort: z.enum(applicationSorts).default('applied').catch('applied'),
    dir: z.enum(['asc', 'desc']).default('desc').catch('desc'),
    // From the daily email. Gone once the page is open.
    organization: z.uuid().optional().catch(undefined),
    shown: z.int().min(1).max(MAX_SHOWN).default(STEP).catch(STEP),
  }),
  search: { middlewares: [stripSearchParams(defaults)] },
  ...opening,
  // Not in the loader: a page that was open before shows without waiting for it,
  // and whether there is a link is decided as the page opens.
  beforeLoad: async ({ context: { queryClient }, cause, search }) => {
    const { organization, ...others } = search
    if (organization) {
      await switchForAddress({ organization })
      throw redirect({
        to: '/dashboard/candidates',
        search: others,
        replace: true,
      })
    }
    if (cause !== 'enter') return
    const viewer = await queryClient.ensureQueryData(viewerQuery)
    if (!viewer?.organization?.canManage) return
    // Not through the query, which can be waiting for a connection. Without the
    // number, there is no link, also when an earlier one is in memory.
    const count = await countEmailsToReview().catch(() => 0)
    queryClient.setQueryData(emailsToReviewCountQuery.queryKey, count)
  },
  loaderDeps: ({ search }) => search,
  loader: async ({ context: { queryClient }, deps, cause }) => {
    // After "Show more", the page shows the rows it has and loads the others
    // itself. Waiting here would replace it with "Loading…".
    if (
      cause === 'stay' &&
      queryClient.getQueryData(applicationsQuery(listBefore(deps)).queryKey)
    ) {
      return
    }
    const viewer = await queryClient.ensureQueryData(viewerQuery)
    await Promise.all([
      queryClient.ensureQueryData(applicationsQuery(listOf(deps))),
      queryClient.ensureQueryData(jobStagesQuery),
      queryClient.ensureQueryData(tagsQuery),
      // Never fails: the number then stays as it was.
      cause === 'stay' &&
        viewer?.organization?.canManage &&
        queryClient.prefetchQuery(emailsToReviewCountQuery),
    ])
  },
  head: () => ({ meta: [{ title: 'Candidates · HirePug' }] }),
  component: Candidates,
})

type Search = ReturnType<typeof Route.useSearch>

/** The first rows, as many as are shown, in the chosen order. */
const listOf = ({ job, tag, sort, dir, shown, ...filter }: Search) => ({
  ...filter,
  page: 1,
  jobId: job || undefined,
  tag: tag || undefined,
  size: shown,
  sort: { by: sort, dir },
})

/** The same list before the last "Show more". */
const listBefore = (search: Search) =>
  listOf({ ...search, shown: search.shown - STEP })

const candidates = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'candidate' : 'candidates'}`

function Candidates() {
  const search = Route.useSearch()
  const { job, tag, ...filter } = search
  const navigate = Route.useNavigate()
  // The address has the next filter then, but `search` is still the one before.
  const loading = useRouterState({ select: (state) => state.isLoading })
  const {
    data: latest,
    isPlaceholderData,
    isFetching,
  } = useQuery({
    ...applicationsQuery(listOf(search)),
    // Without a connection, "Show more" fails instead of waiting for one.
    networkMode: 'always',
    refetchOnReconnect: true,
    // The page for errors, when there are no rows to show.
    throwOnError: (_error, { state }) => state.data === undefined,
  })
  const loaded = isPlaceholderData ? undefined : latest
  // Not the placeholder, which does not follow a change of stage.
  const { data: before } = useQuery({
    ...applicationsQuery(listBefore(search)),
    enabled: !loaded && search.shown > STEP,
    placeholderData: undefined,
    staleTime: Infinity,
  })
  const result = loaded ?? before ?? latest
  /** For the rows after "Show more". */
  const waiting = !loaded && before !== undefined
  const { data: jobs } = useSuspenseQuery(jobStagesQuery)
  const { data: allTags } = useSuspenseQuery(tagsQuery)
  const tags = allTags.filter(
    ({ id, archived, isShown }) => !archived || isShown || id === tag,
  )
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  const canManage = viewer?.organization?.canManage === true
  const { data: toReview = 0 } = useQuery({
    ...emailsToReviewCountQuery,
    enabled: canManage,
  })
  // The last number in the link, which keeps its room when nothing is left. It
  // stays 0 when there was nothing as the page opened: a link that appears would
  // move the list.
  const [linkCount, setLinkCount] = useState(canManage ? toReview : 0)
  if (linkCount > 0 && toReview > 0 && toReview !== linkCount) {
    setLinkCount(toReview)
  }
  const reviewLink = canManage && linkCount > 0 && (
    <Button
      asChild
      variant="link"
      // It gets what the button beside it leaves.
      className={cn(
        'min-w-26 flex-1 justify-start text-left whitespace-normal sm:flex-initial',
        toReview === 0 && 'invisible',
      )}
    >
      <Link to="/dashboard/candidates/needs-review">
        {linkCount.toLocaleString('en-US')}{' '}
        {linkCount === 1 ? 'email needs review' : 'emails need review'}
      </Link>
    </Button>
  )
  const moves = useStageChanges(jobs.flatMap(({ stages }) => stages))
  const stagesOf = new Map(
    jobs.filter((row) => row.canMove).map(({ id, stages }) => [id, stages]),
  )
  const stageNames = new Set(
    jobs
      .filter(({ id }) => !job || id === job)
      .flatMap(({ stages }) => stages.map(({ name }) => name)),
  )
  const open = jobs.filter((row) => row.status === 'open').length
  const filtered = Boolean(
    job || tag || filter.q || filter.stage || filter.status,
  )
  useEffect(() => {
    // On the open page, a filter keeps it in place as long as on other pages.
    Route.update({ pendingMs: undefined, pendingMinMs: undefined })
    return () => void Route.update(opening)
  }, [])
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => setSlow(true), 300)
    return () => {
      clearTimeout(timer)
      setSlow(false)
    }
  }, [waiting])
  const moreButton = useRef<HTMLButtonElement>(null)
  // The last click on "Show more", until the new rows are there.
  const asked = useRef<{ shown: number; click: MouseEvent; left: boolean }>(
    undefined,
  )
  useEffect(() => {
    const onFocus = ({ target }: FocusEvent) => {
      if (asked.current) asked.current.left = target !== moreButton.current
    }
    document.addEventListener('focusin', onFocus)
    return () => document.removeEventListener('focusin', onFocus)
  }, [])
  // Before the note under the table looks for a lost focus.
  useLayoutEffect(() => {
    if (waiting) return
    const from = asked.current
    asked.current = undefined
    // Back can have opened another list instead.
    if (!from || !result || search.shown !== from.shown + STEP) return
    const names = result.rows
      .slice(from.shown)
      .flatMap(({ id }) => document.getElementById(nameId(id)) ?? [])
    ignoreDoubleClick(
      from.click,
      names.flatMap((name) => name.closest('tr') ?? []),
    )
    // The button has gone after the last rows, and the focus with it.
    if (
      names[0] &&
      result.rows.length === result.total &&
      // Someone can have gone on to another control.
      !from.left &&
      document.activeElement === document.body
    ) {
      moves.focusName(names[0])
    }
  }, [search, waiting])
  // A new filter or order starts again with the first rows.
  const change = (changes: Partial<Search>) => {
    if (!('shown' in changes)) asked.current = undefined
    return navigate({
      search: (previous) => ({ ...previous, shown: STEP, ...changes }),
      replace: 'q' in changes || 'shown' in changes,
      resetScroll: !('q' in changes || 'shown' in changes),
    })
  }
  const showMore = (click: MouseEvent) => {
    if (waiting) {
      // Its double click can land on the new rows too.
      if (asked.current) asked.current.click = click
      return
    }
    asked.current = { shown: search.shown, click, left: false }
    void change({ shown: search.shown + STEP })
  }
  const router = useRouter()
  const clear = ({ detail, currentTarget: button }: MouseEvent) => {
    // The button goes away. After a press with the keyboard, the search gets its
    // focus. A tap would open the keyboard of a phone.
    if (detail === 0) {
      const stop = router.subscribe('onRendered', () => {
        stop()
        // Someone can have gone on to another control.
        if (
          [document.body, button].includes(document.activeElement ?? button)
        ) {
          document.getElementById(searchId)?.focus()
        }
      })
    }
    void change({ q: '', job: '', tag: '', stage: '', status: '', page: 1 })
  }

  // Someone lost the tag of the filter, so their row leaves. The focus with it.
  const left = useRef<{ id: string; at: number }>(undefined)
  const allButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const shown = result?.rows
    const from = left.current
    if (!shown || !from || shown.some(({ id }) => id === from.id)) return
    left.current = undefined
    // Someone can have gone on to another control.
    if (document.activeElement !== document.body) return
    const next = shown.at(from.at) ?? shown.at(-1)
    const place = next
      ? document.getElementById(nameId(next.id))
      : allButton.current
    if (place) moves.focusName(place)
  }, [result?.rows])

  if (!result) return null
  const { rows, total, people, exported } = result
  const inFile = exported.applications
  if (total === 0 && !filtered) {
    return (
      <>
        <PageHeader title="Candidates" actions={reviewLink} />
        <EmptyState title="No candidates yet">
          {jobs.length > 0 || canManage
            ? 'People who apply to your jobs will appear here.'
            : 'You see the people who apply to a job when your role on it includes candidates.'}
        </EmptyState>
      </>
    )
  }
  return (
    <>
      {/* Always as high as with the longest texts, so that nothing below moves
      when a filter changes them. Only the width decides whether the actions are
      beside the title. */}
      <div className="@container">
        <div
          className={cn(
            'flex flex-col gap-4',
            // shortcut: room for the sentence on two lines up to 9,999 candidates
            // across 99 open jobs. More of them can still make it wrap in windows
            // of 360 to 376px, and then a filter moves the list.
            canManage
              ? '@max-[18.5rem]:min-h-[178px]'
              : '@max-[18.5rem]:min-h-[100px]',
            reviewLink
              ? '@max-[17rem]:min-h-[188px] @max-[21rem]:min-h-[178px] @min-[43rem]:flex-row @min-[43rem]:items-center @min-[43rem]:justify-between'
              : '@md:flex-row @md:items-center @md:justify-between @md:gap-3',
          )}
        >
          <div className="shrink-0">
            <PageHeader
              title="Candidates"
              description={
                filtered
                  ? `${candidates(people)} ${people === 1 ? 'matches' : 'match'}`
                  : `${candidates(people)} across ${open} open ${open === 1 ? 'job' : 'jobs'}`
              }
            />
          </div>
          {canManage && (
            <div
              className={cn(
                // Room for two lines on a phone.
                'flex min-w-0 items-start gap-x-4 max-sm:min-h-[62px]',
                reviewLink
                  ? [
                      // Under the title, the button comes first, so that it
                      // stays at the left edge when the link goes.
                      '@max-[43rem]:flex-row-reverse @max-[43rem]:justify-end',
                      // The link wraps before the button does.
                      'sm:*:last:shrink-0 @max-md:gap-x-2',
                      // Or the long text would take four lines. The link takes
                      // two, and only in the narrowest windows more.
                      filtered &&
                        '@max-2xs:*:first:min-w-[94.5px] @max-[17rem]:*:first:min-w-19',
                    ]
                  : // Just room for two lines beside the title.
                    '@md:@max-lg:*:last:px-3.5',
              )}
            >
              {reviewLink}
              <ExportMenu
                filter={filter}
                jobId={job || undefined}
                tag={tag || undefined}
                loading={loading}
                label={
                  filtered && inFile > 0
                    ? `Export ${inFile.toLocaleString('en-US')} ${inFile === 1 ? 'application' : 'applications'} as CSV`
                    : 'Export CSV'
                }
              />
            </div>
          )}
        </div>
      </div>
      <ApplicationFilters
        filter={filter}
        onFilter={change}
        stageNames={[...stageNames]}
        onClear={filtered ? clear : undefined}
      >
        <FilterSelect
          label="Job"
          value={job}
          // Another job has other stages.
          onChange={(value) => change({ job: value, stage: '' })}
        >
          <option value="">All jobs</option>
          {jobs.map(({ id, title }) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </FilterSelect>
        {(tags.length > 0 || tag) && (
          <FilterSelect
            label="Tag"
            // Its own width, because the tags change with what people add. On a
            // phone it fits beside the stages.
            className="w-30 xl:max-w-30 xl:flex-none"
            value={tag}
            onChange={(value) => change({ tag: value })}
          >
            <option value="">All tags</option>
            {tags.map(({ id, name, archived }) => (
              <option key={id} value={id}>
                {name}
                {archived && ' (archived)'}
              </option>
            ))}
            {tag && !tags.some(({ id }) => id === tag) && (
              <option value={tag}>Deleted tag</option>
            )}
          </FilterSelect>
        )}
      </ApplicationFilters>
      {rows.length > 0 ? (
        <ApplicationRows
          rows={rows}
          allJobs
          stagesOf={(row) => stagesOf.get(row.jobId)}
          changes={moves}
          onTagsClose={(row) => {
            left.current =
              tag && !row.tags.some(({ id }) => id === tag)
                ? { id: row.id, at: rows.indexOf(row) }
                : undefined
          }}
          sort={{ by: search.sort, dir: search.dir }}
          onSort={({ by, dir }) => change({ sort: by, dir })}
        />
      ) : (
        <div className="grid justify-items-start gap-2 border-t-[1.5px] border-foreground py-12">
          <h2 className="text-[22px] font-bold">No candidates match</h2>
          <p className="text-muted-foreground">
            Try part of a name or email, or remove a filter.
          </p>
          <Button
            ref={allButton}
            variant="secondary"
            size="sm"
            className="mt-3"
            onClick={clear}
          >
            Show all candidates
          </Button>
        </div>
      )}
      {rows.length < total && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <Button
            ref={moreButton}
            variant="secondary"
            size="sm"
            // Not disabled, which would lose the focus.
            aria-disabled={waiting}
            className="transition aria-disabled:opacity-50 aria-disabled:delay-300"
            // shortcut: stops at MAX_SHOWN rows, page through them if teams get that big.
            disabled={!waiting && search.shown >= MAX_SHOWN}
            onClick={showMore}
          >
            Show {Math.min(STEP, total - rows.length)} more
          </Button>
          <span aria-live="polite" className="text-muted-foreground">
            {waiting && slow && <span className="absolute">Loading…</span>}
            {/* Keeps its room, which is a line of its own on a phone. */}
            <span className={waiting && slow ? 'invisible' : undefined}>
              Showing {rows.length.toLocaleString('en-US')} of{' '}
              {total.toLocaleString('en-US')}{' '}
              {total === 1 ? 'application' : 'applications'}
            </span>
          </span>
        </div>
      )}
      <TableChangeNote changes={moves} rows={rows} loading={isFetching} />
    </>
  )
}
