import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import {
  createFileRoute,
  stripSearchParams,
  useRouterState,
} from '@tanstack/react-router'
import { useLayoutEffect, useRef } from 'react'
import { z } from 'zod'
import {
  ApplicationFilters,
  ApplicationRows,
  FilterSelect,
} from '#/components/application-table.tsx'
import { ExportMenu } from '#/components/export-menu.tsx'
import { EmptyState, PageHeader } from '#/components/page.tsx'
import {
  TableChangeNote,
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
import { viewerQuery } from '#/lib/functions/session.ts'

/** How many rows come first, and how many more each "Show more" adds. */
const STEP = 20

const defaults = {
  q: '',
  stage: '',
  status: '',
  page: 1,
  job: '',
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
    sort: z.enum(applicationSorts).default('applied').catch('applied'),
    dir: z.enum(['asc', 'desc']).default('desc').catch('desc'),
    shown: z.int().min(1).max(MAX_SHOWN).default(STEP).catch(STEP),
  }),
  search: { middlewares: [stripSearchParams(defaults)] },
  loaderDeps: ({ search }) => search,
  loader: ({ context: { queryClient }, deps }) =>
    Promise.all([
      queryClient.ensureQueryData(applicationsQuery(listOf(deps))),
      queryClient.ensureQueryData(jobStagesQuery),
    ]),
  head: () => ({ meta: [{ title: 'Candidates · HirePug' }] }),
  component: Candidates,
})

type Search = ReturnType<typeof Route.useSearch>

/** The first rows, as many as are shown, in the chosen order. */
const listOf = ({ job, sort, dir, shown, ...filter }: Search) => ({
  ...filter,
  page: 1,
  jobId: job || undefined,
  size: shown,
  sort: { by: sort, dir },
})

const candidates = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'candidate' : 'candidates'}`

function Candidates() {
  const search = Route.useSearch()
  const { job, ...filter } = search
  const navigate = Route.useNavigate()
  // The address has the next filter then, but `search` is still the one before.
  const loading = useRouterState({ select: (state) => state.isLoading })
  const { data: result, isFetching } = useQuery(
    applicationsQuery(listOf(search)),
  )
  const { data: jobs } = useSuspenseQuery(jobStagesQuery)
  const { data: viewer } = useSuspenseQuery(viewerQuery)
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
  const filtered = Boolean(job || filter.q || filter.stage || filter.status)
  // How many rows there were at "Show more", until the new ones are there.
  const shownBefore = useRef<number>(undefined)
  // The button has gone after the last rows, and the focus with it. Before the
  // note under the table looks for a lost focus.
  useLayoutEffect(() => {
    const before = shownBefore.current
    shownBefore.current = undefined
    if (
      before === undefined ||
      // Back can have opened another list instead.
      search.shown !== before + STEP ||
      !result ||
      result.rows.length < result.total ||
      // Someone can have gone on to another control.
      document.activeElement !== document.body
    ) {
      return
    }
    const first = result.rows[before]
    const name = first && document.getElementById(nameId(first.id))
    if (name) moves.focusName(name)
  }, [search])
  // A new filter or order starts again with the first rows.
  const change = (changes: Partial<Search>) => {
    shownBefore.current = 'shown' in changes ? search.shown : undefined
    return navigate({
      search: (previous) => ({ ...previous, shown: STEP, ...changes }),
      replace: 'q' in changes || 'shown' in changes,
      resetScroll: !('q' in changes || 'shown' in changes),
    })
  }
  const clear = () => change({ q: '', job: '', stage: '', status: '', page: 1 })

  if (!result) return null
  const { rows, total, people, exported } = result
  const inFile = exported.applications
  if (total === 0 && !filtered) {
    return (
      <>
        <PageHeader title="Candidates" />
        <EmptyState title="No candidates yet">
          {jobs.length > 0 || viewer?.organization?.canManage
            ? 'People who apply to your jobs will appear here.'
            : 'You see the people who apply to a job when your role on it includes candidates.'}
        </EmptyState>
      </>
    )
  }
  return (
    <>
      <PageHeader
        title="Candidates"
        description={
          filtered
            ? `${candidates(people)} ${people === 1 ? 'matches' : 'match'}`
            : `${candidates(people)} across ${open} open ${open === 1 ? 'job' : 'jobs'}`
        }
        actions={
          // Room for two lines on a phone, so that nothing below moves when its
          // text changes. Nobody else has a button.
          <div className="not-empty:max-sm:min-h-[62px]">
            <ExportMenu
              filter={filter}
              jobId={job || undefined}
              loading={loading}
              label={
                filtered && inFile > 0
                  ? `Export ${inFile.toLocaleString('en-US')} ${inFile === 1 ? 'application' : 'applications'} as CSV`
                  : 'Export CSV'
              }
            />
          </div>
        }
      />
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
      </ApplicationFilters>
      {rows.length > 0 ? (
        <ApplicationRows
          rows={rows}
          allJobs
          stagesOf={(row) => stagesOf.get(row.jobId)}
          changes={moves}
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
            variant="secondary"
            size="sm"
            // shortcut: stops at MAX_SHOWN rows, page through them if teams get that big.
            disabled={search.shown >= MAX_SHOWN}
            onClick={() => change({ shown: search.shown + STEP })}
          >
            Show {Math.min(STEP, total - rows.length)} more
          </Button>
          <span className="text-muted-foreground">
            Showing {rows.length.toLocaleString('en-US')} of{' '}
            {total.toLocaleString('en-US')}{' '}
            {total === 1 ? 'application' : 'applications'}
          </span>
        </div>
      )}
      <TableChangeNote changes={moves} rows={rows} loading={isFetching} />
    </>
  )
}
