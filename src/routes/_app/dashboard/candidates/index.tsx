import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import {
  Link,
  createFileRoute,
  redirect,
  stripSearchParams,
  useHydrated,
  useRouter,
  useRouterState,
} from '@tanstack/react-router'
import type { HistoryLocation } from '@tanstack/react-router'
import { cn } from 'cn'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { z } from 'zod'
import {
  ApplicationRows,
  FilterSelect,
  useRowLeft,
} from '#/components/application-table.tsx'
import { ExportMenu } from '#/components/export-menu.tsx'
import {
  FilterBar,
  ResetButton,
  canLoadHere,
  focusAddFilter,
  loadChosen,
  searchId,
  useAddress,
  useCanLoad,
  zoneOf,
} from '#/components/filter-bar.tsx'
import { EmptyState, LoadingPart, PageHeader } from '#/components/page.tsx'
import { SearchBox } from '#/components/search-box.tsx'
import { Segmented } from '#/components/segmented.tsx'
import {
  TableChangeNote,
  ignoreDoubleClick,
  nameId,
  tablesKey,
  useStageChanges,
} from '#/components/stage-change.tsx'
import { AddToPoolDialog, PoolRows } from '#/components/talent-pool.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  applicationFilterSchema,
  isFiltered,
  noFilter,
} from '#/lib/application.ts'
import type { ApplicationConditions } from '#/lib/application.ts'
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
import { talentPoolKey, talentPoolQuery } from '#/lib/functions/talent-pool.ts'

/** How many rows come first, and how many more each "Show more" adds. */
const STEP = 20

/**
 * "Loading…" comes after 0.3 seconds when the page opens, and goes as soon as
 * the page is ready.
 */
const opening = { pendingMs: 300, pendingMinMs: 0 }

const views = [
  { value: 'jobs', label: 'Jobs' },
  { value: 'pool', label: 'Talent pool' },
] as const

const defaults = {
  ...noFilter,
  view: 'jobs',
  sort: 'applied',
  dir: 'desc',
  shown: STEP,
} as const

/** The entry that Back or Forward has just gone to, for `beforeLoad`. */
let wentTo: string | undefined
if (typeof document !== 'undefined') {
  window.addEventListener(
    'popstate',
    (event) => {
      const state: HistoryLocation['state'] | null = event.state
      wentTo = state?.__TSR_key
    },
    // Before the listener of the router, which loads the page.
    { capture: true },
  )
}

export const Route = createFileRoute('/_app/dashboard/candidates/')({
  validateSearch: applicationFilterSchema.extend({
    view: z.enum(['jobs', 'pool']).default('jobs').catch('jobs'),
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
  beforeLoad: async ({ context: { queryClient }, cause, search, location }) => {
    const { organization, ...others } = search
    if (organization) {
      await switchForAddress({ organization })
      throw redirect({
        to: '/dashboard/candidates',
        search: others,
        replace: true,
      })
    }
    if (cause === 'preload') return
    // A filter that is pressed on the open page has an entry of its own.
    const isTravel = wentTo !== undefined && wentTo === location.state.__TSR_key
    wentTo = undefined
    if (cause === 'stay' && !(isTravel && search.view === 'pool')) return
    const viewer = await queryClient.ensureQueryData(viewerQuery)
    if (!viewer?.organization?.canManage) {
      // They can have got the right to hire since, and the switch would come
      // later and move the list. Without a quick answer, the page opens as it
      // was, before "Loading…" comes, and the switch appears with the answer.
      // For an address of the talent pool it waits: the list by job would turn
      // into the pool by itself.
      const known = queryClient.getQueryData(jobStagesQuery.queryKey)
      if (known && !known.some((row) => row.canMove)) {
        // Never fails. Asks again when an earlier request still waits.
        const answer = queryClient.refetchQueries({
          queryKey: jobStagesQuery.queryKey,
        })
        await (search.view === 'pool'
          ? answer
          : Promise.race([
              answer,
              new Promise((resolve) => setTimeout(resolve, 200)),
            ]))
      }
      return
    }
    if (cause === 'stay') return
    // Not through the query, which can be trying again for seconds. Without the
    // number, there is no link, also when an earlier one is in memory.
    const count = await countEmailsToReview().catch(() => 0)
    queryClient.setQueryData(emailsToReviewCountQuery.queryKey, count)
  },
  loaderDeps: ({ search }) => search,
  loader: async ({ context: { queryClient }, deps, cause }) => {
    const viewer = await queryClient.ensureQueryData(viewerQuery)
    const asksPool =
      viewer?.organization?.canManage ||
      (await queryClient.ensureQueryData(jobStagesQuery)).some(
        (row) => row.canMove,
      )
    const inPool = deps.view === 'pool' && asksPool
    // They can have got the right to see it since. Never fails. When the page
    // opens, `beforeLoad` asks.
    if (cause === 'stay' && !asksPool)
      void queryClient.prefetchQuery(jobStagesQuery)
    const before = inPool
      ? talentPoolQuery(poolListOf(beforeMore(deps)))
      : applicationsQuery(listOf(beforeMore(deps)))
    // After "Show more", the page shows the rows it has and loads the others
    // itself, and after a change of view it shows no rows. Waiting here would
    // replace it with "Loading…", or keep the rows of the other view.
    if (
      cause === 'stay' &&
      (queryClient.getQueryData(before.queryKey) ||
        !queryClient.getQueryCache().find({
          queryKey: inPool ? talentPoolKey : tablesKey,
          exact: false,
          type: 'active',
        }))
    ) {
      return
    }
    const list = async () => {
      const pool =
        inPool &&
        (await queryClient.ensureQueryData(talentPoolQuery(poolListOf(deps))))
      // Null: they have just lost the right to see it.
      if (!pool && canLoadHere(deps)) {
        await queryClient.ensureQueryData(applicationsQuery(listOf(deps)))
      }
    }
    await Promise.all([
      list(),
      queryClient.ensureQueryData(jobStagesQuery),
      queryClient.ensureQueryData(tagsQuery),
      loadChosen(queryClient, deps),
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

// The menu of the pool chooses one tag.
const poolListOf = ({ q, tag: [tag], shown }: Search) => ({
  q,
  tag,
  size: shown,
})

const conditionsOf = (search: Search): ApplicationConditions => ({
  ...applicationFilterSchema.parse(search),
  timeZone: zoneOf(search),
})

/** The first rows, as many as are shown, in the chosen order. */
const listOf = (search: Search) => ({
  ...conditionsOf(search),
  page: 1,
  size: search.shown,
  sort: { by: search.sort, dir: search.dir },
})

/** Before the last "Show more". */
const beforeMore = (search: Search) => ({
  ...search,
  shown: search.shown - STEP,
})

const listOptions = {
  // Without a connection, "Show more" fails instead of waiting for one.
  networkMode: 'always',
  refetchOnReconnect: true,
  // The page for errors, when there are no rows to show.
  throwOnError: (_error: Error, { state }: { state: { data: unknown } }) =>
    state.data === undefined,
  // No rows of another list.
  placeholderData: undefined,
} as const

const candidates = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'candidate' : 'candidates'}`
const people = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'person' : 'people'}`

function ReviewLink({ count, isDone }: { count: number; isDone: boolean }) {
  const ref = useRef<HTMLButtonElement>(null)
  // It hides with the last email, and goes away with the right to manage. The
  // focus would go with it.
  useLayoutEffect(() => {
    const link = ref.current
    return () => {
      if (document.activeElement !== link) return
      const title = document.querySelector('h1')
      // Once React is done. Not when the whole page goes away, the title too.
      queueMicrotask(() => {
        if (!title) return
        title.tabIndex = -1
        title.focus({ preventScroll: true })
      })
    }
  }, [isDone])
  return (
    <Button
      ref={ref}
      asChild
      variant="link"
      // It gets what the button beside it leaves.
      className={cn(
        'min-w-26 flex-1 justify-start text-left whitespace-normal sm:flex-initial',
        isDone && 'invisible',
      )}
    >
      <Link to="/dashboard/candidates/needs-review">
        {count.toLocaleString('en-US')}{' '}
        {count === 1 ? 'email needs review' : 'emails need review'}
      </Link>
    </Button>
  )
}

function Candidates() {
  const search = Route.useSearch()
  const { q } = search
  const filter = useAddress(applicationFilterSchema, search)
  const navigate = Route.useNavigate()
  // The address has the next filter then, but `search` is still the one before.
  const loading = useRouterState({ select: (state) => state.isLoading })
  const { data: jobs } = useSuspenseQuery(jobStagesQuery)
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  const canManage = viewer?.organization?.canManage === true
  const asksPool = canManage || jobs.some((row) => row.canMove)
  const { data: latestPool } = useQuery({
    ...talentPoolQuery(poolListOf(search)),
    ...listOptions,
    enabled: asksPool && search.view === 'pool',
  })
  // They have just lost the right to see it. An answer from before says nothing
  // in the other view.
  const isRefused = search.view === 'pool' && latestPool === null
  const seesPool = asksPool && !isRefused
  const inPool = seesPool && search.view === 'pool'
  const view = inPool ? 'pool' : 'jobs'
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!isRefused) return
    // Also the people from before, under other filters.
    queryClient.removeQueries({
      queryKey: talentPoolKey,
      type: 'inactive',
      fetchStatus: 'idle',
    })
    void queryClient.invalidateQueries({ queryKey: jobStagesQuery.queryKey })
    // They can get it back, and the pool would open with this answer.
    return () =>
      void queryClient.resetQueries({
        queryKey: talentPoolKey,
        predicate: ({ state }) => state.data === null,
      })
  }, [isRefused, queryClient])
  const canLoad = useCanLoad(search)
  const { data: latestList, isFetching } = useQuery({
    ...applicationsQuery(listOf(search)),
    ...listOptions,
    enabled: !inPool && canLoad,
  })
  const latest = inPool ? latestPool : latestList
  const { data: poolBefore } = useQuery({
    ...talentPoolQuery(poolListOf(beforeMore(search))),
    enabled: inPool && !latest && search.shown > STEP,
    staleTime: Infinity,
  })
  const { data: listBefore } = useQuery({
    ...applicationsQuery(listOf(beforeMore(search))),
    enabled: !inPool && canLoad && !latest && search.shown > STEP,
    placeholderData: undefined,
    staleTime: Infinity,
  })
  const before = (inPool ? poolBefore : listBefore) ?? undefined
  const pool = inPool ? (latestPool ?? poolBefore) : undefined
  const list = inPool ? undefined : (latestList ?? listBefore)
  const result = pool ?? list
  /** For the rows after "Show more". */
  const waiting = !latest && before !== undefined
  const { data: allTags } = useSuspenseQuery(tagsQuery)
  const tag = search.tag[0] ?? ''
  const tags = allTags.filter(
    ({ id, archived, isShown }) => !archived || isShown || id === tag,
  )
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
    <ReviewLink count={linkCount} isDone={toReview === 0} />
  )
  const moves = useStageChanges(jobs.flatMap(({ stages }) => stages))
  const stagesOf = new Map(
    jobs.filter((row) => row.canMove).map(({ id, stages }) => [id, stages]),
  )
  const open = jobs.filter((row) => row.status === 'open').length
  const filtered = inPool
    ? Boolean(q || tag)
    : isFiltered(applicationFilterSchema.parse(search))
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
  const change = (
    changes: Partial<Search> | ((previous: Search) => Partial<Search>),
    {
      replace = false,
      resetScroll = !replace,
    }: { replace?: boolean; resetScroll?: boolean } = {},
  ) => {
    asked.current = undefined
    return navigate({
      search: (previous) => ({
        ...previous,
        shown: STEP,
        ...(typeof changes === 'function' ? changes(previous) : changes),
      }),
      replace,
      resetScroll,
    })
  }
  const showMore = (click: MouseEvent) => {
    if (waiting) {
      // Its double click can land on the new rows too.
      if (asked.current) asked.current.click = click
      return
    }
    void change({ shown: search.shown + STEP }, { replace: true })
    asked.current = { shown: search.shown, click, left: false }
  }
  const router = useRouter()
  const clear = ({ detail, currentTarget: button }: MouseEvent) => {
    if (!inPool) {
      void change(noFilter)
      focusAddFilter()
      return
    }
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
    void change(noFilter)
  }

  const allButton = useRef<HTMLButtonElement>(null)
  const onTagsClose = useRowLeft(
    result?.rows,
    inPool ? search.tag.slice(0, 1) : search.tag,
    moves.focusName,
    allButton,
  )

  const tagFilter = (tags.length > 0 || tag) && (
    <FilterSelect
      label="Tag"
      // Its own width, because the tags change with what people add.
      className="w-[min(11rem,50%-0.375rem)] sm:w-60"
      title={tags.find(({ id }) => id === tag)?.name}
      value={tag}
      onChange={(value) => change({ tag: value ? [value] : [] })}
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
  )
  // A press from before the page is ready would be lost.
  const hydrated = useHydrated()
  const addButton = useRef<HTMLButtonElement>(null)
  const [adding, setAdding] = useState(false)
  if (adding && !inPool) setAdding(false)
  const addPerson = (
    <Button
      ref={addButton}
      disabled={!hydrated}
      onClick={() => setAdding(true)}
    >
      Add person
    </Button>
  )
  const isEmpty = result?.total === 0 && !filtered
  // The header is lower while there are no candidates, and no switch, which would
  // move with the other view. Once it is not, it stays that way.
  const [isHigh, setHigh] = useState(false)
  if ((seesPool || (result && !isEmpty)) && !isHigh) setHigh(true)
  const switchRow = seesPool && (
    <div key="view" className="flex flex-wrap items-center gap-3">
      <Segmented
        label="View"
        options={views}
        value={view}
        disabled={!hydrated}
        onChange={(next) => {
          if (next === view) return
          asked.current = undefined
          moves.clear()
          void navigate({ search: { view: next } })
        }}
      />
      {/* Beside the title for others, where the other view has a button too. */}
      {!canManage && pool && !isEmpty && (
        <div className="ml-auto">{addPerson}</div>
      )}
      {canManage && (
        <Link
          to="/dashboard/candidates/deleted"
          // On a phone on two lines beside the switch. Below it, it would push the
          // filters out of sight in a low window.
          className="flex min-h-11 flex-1 items-center justify-end text-right leading-tight font-semibold text-link hover:text-primary sm:ml-auto sm:flex-initial"
        >
          Recently deleted
        </Link>
      )}
    </div>
  )
  const dialog = adding && (
    <AddToPoolDialog
      key="dialog"
      returnFocus={addButton}
      onClose={() => setAdding(false)}
    />
  )
  const empty = pool ? (
    <EmptyState title="The talent pool is empty" action={addPerson}>
      Add good people from their application, or add someone who never applied.
    </EmptyState>
  ) : (
    <EmptyState title="No candidates yet">
      {jobs.length > 0 || canManage
        ? 'People who apply to your jobs will appear here.'
        : 'You see the people who apply to a job when your role on it includes candidates.'}
    </EmptyState>
  )
  if (!isHigh) {
    return (
      <>
        <PageHeader title="Candidates" />
        {result ? empty : <LoadingPart />}
      </>
    )
  }
  // Without a text, it keeps the room of one.
  let summary = '\u00a0'
  if (pool && !isEmpty) {
    summary = filtered
      ? `${people(pool.total)} ${pool.total === 1 ? 'matches' : 'match'}`
      : `${people(pool.total)} in the talent pool`
  } else if (list && !isEmpty) {
    summary = filtered
      ? `${candidates(list.people)} ${list.people === 1 ? 'matches' : 'match'}`
      : `${candidates(list.people)} across ${open} open ${open === 1 ? 'job' : 'jobs'}`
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
            <PageHeader title="Candidates" description={summary} />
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
              {!inPool && reviewLink}
              {pool && !isEmpty && addPerson}
              {list && !isEmpty && (
                <ExportMenu
                  filter={conditionsOf(search)}
                  loading={loading}
                  label={
                    filtered && list.exported > 0
                      ? `Export ${list.exported.toLocaleString('en-US')} ${list.exported === 1 ? 'application' : 'applications'} as CSV`
                      : 'Export CSV'
                  }
                />
              )}
            </div>
          )}
        </div>
      </div>
      {switchRow}
      {!result && <LoadingPart />}
      {isEmpty && empty}
      {pool && !isEmpty && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <SearchBox
              id={searchId}
              label="Search by name or email"
              value={q}
              onSearch={(text) => change({ q: text }, { replace: true })}
            />
            {tagFilter}
            <ResetButton onReset={filtered ? clear : undefined} />
          </div>
          <p className="text-muted-foreground">
            Owners, admins and everyone who can hire on a job see these people.
          </p>
        </>
      )}
      {list && !isEmpty && (
        <FilterBar
          filter={filter}
          jobs={jobs}
          onChange={(next, isSameStep) =>
            change(
              (previous) => applicationFilterSchema.parse(next(previous)),
              { replace: isSameStep, resetScroll: false },
            )
          }
          onReset={() => change(noFilter)}
        />
      )}
      {pool && pool.rows.length > 0 && (
        <PoolRows rows={pool.rows} onTagsClose={onTagsClose} />
      )}
      {list && list.rows.length > 0 && (
        <ApplicationRows
          rows={list.rows}
          allJobs
          stagesOf={(row) => stagesOf.get(row.jobId)}
          changes={moves}
          onTagsClose={onTagsClose}
          sort={{ by: search.sort, dir: search.dir }}
          onSort={({ by, dir }) => change({ sort: by, dir })}
        />
      )}
      {result?.rows.length === 0 && !isEmpty && (
        <div className="grid justify-items-start gap-2 border-t-[1.5px] border-foreground py-12">
          <h2 className="text-[22px] font-bold">
            {pool ? 'No people match' : 'No candidates match'}
          </h2>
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
            {pool ? 'Show everyone' : 'Show all candidates'}
          </Button>
        </div>
      )}
      {result && result.rows.length < result.total && (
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
            Show {Math.min(STEP, result.total - result.rows.length)} more
          </Button>
          <span aria-live="polite" className="text-muted-foreground">
            {waiting && slow && <span className="absolute">Loading…</span>}
            {/* Keeps its room, which is a line of its own on a phone. */}
            <span className={waiting && slow ? 'invisible' : undefined}>
              Showing {result.rows.length.toLocaleString('en-US')} of{' '}
              {pool
                ? people(pool.total)
                : `${result.total.toLocaleString('en-US')} ${result.total === 1 ? 'application' : 'applications'}`}
            </span>
          </span>
        </div>
      )}
      {list && !isEmpty && (
        <TableChangeNote
          changes={moves}
          rows={list.rows}
          loading={isFetching}
        />
      )}
      {dialog}
    </>
  )
}
