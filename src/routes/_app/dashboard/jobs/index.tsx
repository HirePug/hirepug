import { useState } from 'react'
import type { ReactNode } from 'react'
import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import {
  Link,
  createFileRoute,
  stripSearchParams,
} from '@tanstack/react-router'
import { cn } from 'cn'
import { z } from 'zod'
import { nativeSelectClass } from '#/components/form.tsx'
import { PlusIcon } from '#/components/icons.tsx'
import { EmptyState, PageHeader, Tabs, tabLink } from '#/components/page.tsx'
import { SearchBox } from '#/components/search-box.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#/components/ui/table.tsx'
import { jobsOverviewQuery } from '#/lib/functions/home.ts'
import { jobsQuery } from '#/lib/functions/jobs.ts'
import type { listJobs } from '#/lib/functions/jobs.ts'
import { viewerQuery } from '#/lib/functions/session.ts'
import { jobStatuses, jobVisibilities, keysOf } from '#/lib/jobs.ts'

export const Route = createFileRoute('/_app/dashboard/jobs/')({
  validateSearch: z.object({
    status: z.enum(keysOf(jobStatuses)).default('open').catch('open'),
    // A search such as "42" arrives as a number.
    q: z.coerce.string().max(200).default('').catch(''),
    department: z.coerce.string().max(120).default('').catch(''),
  }),
  search: {
    middlewares: [stripSearchParams({ status: 'open', q: '', department: '' })],
  },
  loaderDeps: ({ search }) => search,
  loader: ({ context, deps }) =>
    Promise.all([
      context.queryClient.ensureQueryData(jobsQuery(deps)),
      context.queryClient.ensureQueryData(jobsOverviewQuery),
    ]),
  head: () => ({ meta: [{ title: 'Jobs · HirePug' }] }),
  // The same page, with grey rows while the jobs load. One chunk, or the
  // pending page cannot find JobList in the production build.
  codeSplitGroupings: [['component', 'pendingComponent']],
  component: JobList,
  pendingComponent: JobList,
})

type Job = Awaited<ReturnType<typeof listJobs>>[number]

const columns = {
  title: 'Job',
  applied: 'Applied',
  inProgress: 'In progress',
  offer: 'Offer',
  applicants: 'Everyone',
} as const
type SortKey = keyof typeof columns

const emptyTabs = {
  open: ['No open jobs', 'Open a draft to start taking applicants.'],
  draft: ['No drafts', "Jobs you start but haven't opened yet are kept here."],
  closed: [
    'No closed jobs',
    'When you stop taking applicants for a job, it moves here.',
  ],
  archived: [
    'No archived jobs',
    'Archive a closed job to keep its history out of the way.',
  ],
}

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? '' : 's'}`

function JobList() {
  const search = Route.useSearch()
  const { status, q, department } = search
  const navigate = Route.useNavigate()
  const { data: jobs } = useQuery(jobsQuery(search))
  const { data: overview } = useQuery(jobsOverviewQuery)
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  const seesAll = viewer?.organization?.canManage
  const [sort, setSort] = useState<{ by: SortKey; dir: 1 | -1 }>({
    by: 'applied',
    dir: -1,
  })

  const first = overview?.jobs === 0
  const filtered = Boolean(q || department)
  const reset = () =>
    navigate({ search: { status: 'open', q: '', department: '' } })

  const summary = !overview
    ? 'Loading your jobs'
    : first
      ? seesAll
        ? 'You have no jobs yet.'
        : "You're not on any jobs yet."
      : overview.waiting > 0
        ? `${overview.waiting === 1 ? '1 person is' : `${overview.waiting} people are`} waiting for a first look, across ${plural(overview.jobsWaiting, 'job')}.`
        : `${plural(overview.openJobs, 'open job')}`

  const newJob = (
    <Button asChild>
      <Link to="/dashboard/jobs/new">
        <PlusIcon className="size-5" />
        New job
      </Link>
    </Button>
  )

  return (
    <>
      <PageHeader
        title="Jobs"
        description={summary}
        actions={!first && newJob}
      />
      {overview?.seesPeople && overview.waiting === 0 && (
        <EmptyState title="You're all caught up">
          Every applicant has had a first look. New ones will show up here.
        </EmptyState>
      )}
      {first ? (
        <>
          {seesAll ? <FirstJob action={newJob} /> : <NoJobs action={newJob} />}
          {overview.sampleJobId && (
            <Link
              to="/dashboard/jobs/$jobId/applicants"
              params={{ jobId: overview.sampleJobId }}
              className="flex min-h-11 items-center self-start font-semibold text-link hover:text-primary"
            >
              Open the sample job
            </Link>
          )}
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <Tabs
              label="Job status"
              // The count makes the first one wider.
              layout={`${status} ${overview?.openJobs}`}
              className="-ml-4 flex max-w-[calc(100%+1rem)] gap-2 overflow-x-auto [scrollbar-width:none]"
            >
              {keysOf(jobStatuses).map((key) => (
                <Link
                  key={key}
                  from={Route.fullPath}
                  search={(previous) => ({ ...previous, status: key })}
                  resetScroll={false}
                  {...tabLink}
                  // Otherwise the default status always counts as active.
                  activeOptions={{ exact: true }}
                >
                  {jobStatuses[key]}
                  {key === 'open' && overview && ` (${overview.openJobs})`}
                </Link>
              ))}
            </Tabs>
            <div className="flex max-w-full flex-wrap gap-3">
              {filtered && (
                <Button
                  variant="link"
                  className="min-h-12 px-2"
                  onClick={reset}
                >
                  Clear filters
                </Button>
              )}
              <select
                aria-label="Department"
                className={`${nativeSelectClass} rounded-full px-4`}
                value={department}
                onChange={(event) =>
                  navigate({
                    search: (previous) => ({
                      ...previous,
                      department: event.target.value,
                    }),
                    replace: true,
                  })
                }
              >
                <option value="">All departments</option>
                {[
                  ...new Set([
                    ...(overview?.departments ?? []),
                    ...(department ? [department] : []),
                  ]),
                ].map((name) => (
                  // Without a value, the browser would merge double spaces.
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <SearchBox
                className="flex-[0_1_280px] sm:w-[280px]"
                label="Search title or location"
                value={q}
                onSearch={(text) =>
                  navigate({
                    search: (previous) => ({ ...previous, q: text }),
                    replace: true,
                  })
                }
              />
            </div>
          </div>
          {!jobs ? (
            <Skeleton />
          ) : jobs.length > 0 ? (
            <div className="@container">
              <JobTable jobs={jobs} sort={sort} onSort={setSort} />
            </div>
          ) : (
            <div className="flex flex-col items-start gap-2 border-t-[1.5px] border-foreground py-12">
              <h2 className="text-[22px] font-bold">
                {filtered
                  ? `No ${jobStatuses[status].toLowerCase()} jobs match`
                  : emptyTabs[status][0]}
              </h2>
              <p className="text-muted-foreground">
                {filtered
                  ? 'Try a different word, or clear your search and department.'
                  : emptyTabs[status][1]}
              </p>
              {(filtered || status !== 'open') && (
                <Button
                  variant="secondary"
                  size="sm"
                  className="mt-3"
                  onClick={reset}
                >
                  {filtered ? 'Show all open jobs' : 'Back to open jobs'}
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </>
  )
}

function JobTable({
  jobs,
  sort,
  onSort,
}: {
  jobs: Job[]
  sort: { by: SortKey; dir: 1 | -1 }
  onSort: (sort: { by: SortKey; dir: 1 | -1 }) => void
}) {
  const sorted = [...jobs].sort((a, b) => {
    const inProgress = (b.people?.inProgress ?? 0) - (a.people?.inProgress ?? 0)
    if (sort.by === 'title') {
      return a.title.localeCompare(b.title) * sort.dir || inProgress
    }
    // Jobs without numbers come last, whatever the direction.
    if (!a.people || !b.people) return Number(!a.people) - Number(!b.people)
    return (a.people[sort.by] - b.people[sort.by]) * sort.dir || inProgress
  })
  // A phone scrolls the whole table sideways. Everywhere else it fits: where the
  // container is too narrow, first the dots go, then "Everyone".
  const everyone = 'sm:@max-[34rem]:hidden'
  const widths = [
    // Then all the room that the others leave.
    'w-[29%] sm:@max-[34rem]:w-full',
    'w-[20%]',
    'w-[20%]',
    'w-[9%]',
    cn('w-[11%]', everyone),
  ]
  const cells = [
    { key: 'applied', label: 'applied', color: 'var(--primary)' },
    { key: 'inProgress', label: 'in progress', color: '#5694D6' },
    { key: 'offer', label: 'with an offer', color: 'var(--foreground)' },
  ] as const
  return (
    <Table className="max-sm:min-w-[980px]">
      <TableHeader>
        <TableRow>
          {keysOf(columns).map((key, index) => {
            const on = sort.by === key
            return (
              <TableHead
                key={key}
                aria-sort={
                  on ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'
                }
                className={widths[index]}
              >
                <button
                  type="button"
                  className="flex min-h-11 items-center gap-1.5"
                  onClick={() =>
                    onSort({
                      by: key,
                      dir: on
                        ? (-sort.dir as 1 | -1)
                        : key === 'title'
                          ? 1
                          : -1,
                    })
                  }
                >
                  {columns[key]}
                  <span aria-hidden className="text-xs text-primary">
                    {on && (sort.dir > 0 ? '▲' : '▼')}
                  </span>
                </button>
              </TableHead>
            )
          })}
          <TableHead className="w-[11%]">
            <span className="sr-only">Next step</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sorted.map((job) => (
          <TableRow key={job.id} className="hover:bg-transparent">
            <th scope="row" className="py-2.5 pr-3 text-left font-normal">
              <div className="flex flex-col gap-px">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <Link
                    to="/dashboard/jobs/$jobId"
                    params={{ jobId: job.id }}
                    className="text-[17px] font-semibold wrap-anywhere hover:text-primary"
                  >
                    {job.title}
                  </Link>
                  {job.visibility === 'unlisted' && (
                    <Badge variant="secondary">
                      {jobVisibilities.unlisted}
                    </Badge>
                  )}
                </div>
                <span className="text-sm wrap-anywhere text-muted-foreground">
                  {[job.department, job.location].filter(Boolean).join(', ')}
                </span>
              </div>
            </th>
            {cells.map(({ key, ...dots }) => (
              <TableCell key={key} className="py-2.5">
                {job.people ? (
                  <Dots count={job.people[key]} {...dots} />
                ) : (
                  <NotShown />
                )}
              </TableCell>
            ))}
            <TableCell className={cn('py-2.5 text-muted-foreground', everyone)}>
              {job.people ? job.people.applicants : <NotShown />}
            </TableCell>
            <TableCell className="py-2.5 pr-0 text-right">
              {job.people && job.people.applied > 0 && (
                <Button asChild variant="secondary" size="sm">
                  <Link
                    to="/dashboard/jobs/$jobId/applicants"
                    params={{ jobId: job.id }}
                    aria-label={`Review ${job.people.applied} new applicants for ${job.title}`}
                  >
                    Review
                  </Link>
                </Button>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

const NotShown = () => (
  <span className="text-muted-foreground">
    <span aria-hidden>–</span>
    <span className="sr-only">Not shown for your role</span>
  </span>
)

/** A count with up to 30 dots, 10 to a row. */
function Dots({
  count,
  label,
  color,
}: {
  count: number
  label: string
  color: string
}) {
  const rows = []
  for (let left = Math.min(count, 30); left > 0; left -= 10) {
    rows.push(Math.min(left, 10) * 14)
  }
  return (
    <div
      role="img"
      aria-label={`${count} ${label}`}
      className="flex items-center gap-2"
    >
      <span
        className={`min-w-[22px] shrink-0 font-semibold ${count ? '' : 'text-[#66747F]'}`}
      >
        {count}
      </span>
      <span className="flex flex-col gap-0.5 sm:@max-4xl:hidden">
        {rows.map((width, index) => (
          <span
            key={index}
            className="block h-3"
            style={{
              width,
              background: `radial-gradient(circle at 6px 6px, ${color} 5px, transparent 5.6px) 0 0 / 14px 12px`,
            }}
          />
        ))}
      </span>
    </div>
  )
}

function Skeleton() {
  return (
    <div
      role="status"
      aria-label="Loading jobs"
      className="border-t-[1.5px] border-foreground"
    >
      {[18, 15, 22, 14, 20, 16].map((width) => (
        <div
          key={width}
          className="flex h-16 items-center gap-[4%] border-b border-border"
        >
          <span
            className="h-4 rounded-lg bg-skeleton"
            style={{ width: `${width}%` }}
          />
          <span className="flex-1" />
          <span className="h-3 w-[14%] rounded-md bg-skeleton" />
          <span className="h-3 w-[14%] rounded-md bg-skeleton" />
          <span className="h-3 w-[8%] rounded-md bg-skeleton" />
          <span className="h-10 w-[100px] rounded-full bg-skeleton" />
        </div>
      ))}
    </div>
  )
}

function FirstStep({
  title,
  action,
  children,
}: {
  title: string
  action: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-9 gap-y-6">
      <img src="/pug.svg" alt="" className="h-[140px] w-[196px] shrink-0" />
      <div className="flex flex-[1_1_340px] flex-col items-start gap-2.5">
        <h2 className="text-[32px] leading-[1.15] font-bold tracking-[-0.025em]">
          {title}
        </h2>
        <p className="max-w-[52ch] text-[17px] leading-normal text-muted-foreground">
          {children}
        </p>
        <div className="pt-2.5">{action}</div>
      </div>
    </div>
  )
}

/** For members who are on no job. Does not say whether there are others. */
function NoJobs({ action }: { action: ReactNode }) {
  return (
    <div className="py-7">
      <FirstStep title="No jobs to show yet" action={action}>
        You see the jobs you create, and the jobs whose hiring team you are on.
        Ask an owner or admin to add you.
      </FirstStep>
    </div>
  )
}

function FirstJob({ action }: { action: ReactNode }) {
  const steps = [
    [
      '1. Describe the job',
      'Add the title, the place and what the person will do.',
    ],
    [
      '2. Choose what to ask',
      'Decide what applicants must fill in, and add your own questions.',
    ],
    [
      '3. Open it and share the link',
      'It appears on your careers page, and applicants show up here.',
    ],
  ]
  return (
    <div className="flex flex-col gap-10 py-7">
      <FirstStep title="Post your first job" action={action}>
        It takes three steps, and nobody sees the job until you open it.
      </FirstStep>
      <ol className="flex flex-wrap gap-x-8 gap-y-6">
        {steps.map(([title, text]) => (
          <li
            key={title}
            className="flex flex-[1_1_220px] flex-col gap-1.5 border-t-[1.5px] border-foreground pt-3.5"
          >
            <span className="text-[17px] font-bold">{title}</span>
            <span className="leading-normal text-muted-foreground">{text}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}
