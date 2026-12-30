import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import {
  createFileRoute,
  stripSearchParams,
  useHydrated,
} from '@tanstack/react-router'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { BarList } from '#/components/bar-list.tsx'
import { keepInPlace } from '#/components/conversation.tsx'
import { Field, nativeSelectClass } from '#/components/form.tsx'
import { LineChart } from '#/components/line-chart.tsx'
import { PageHeader, PageTitle } from '#/components/page.tsx'
import { formatMonth } from '#/components/time.tsx'
import { Button } from '#/components/ui/button.tsx'
import { ADDED_BY_TEAM, applicationOrigins } from '#/lib/application.ts'
import { jobStagesQuery } from '#/lib/functions/applications.ts'
import { reportQuery } from '#/lib/functions/reports.ts'
import type { getReport } from '#/lib/functions/reports.ts'
import { keysOf } from '#/lib/jobs.ts'
import {
  dayRange,
  formatDays,
  formatWait,
  percent,
  roundDays,
  shortDay,
  summary,
} from '#/lib/report-summary.ts'
import { EARLIEST_DAY, periods, reportFilterSchema } from '#/lib/reports.ts'
import type { ReportFilter } from '#/lib/reports.ts'

export const Route = createFileRoute('/_app/dashboard/reports')({
  validateSearch: reportFilterSchema,
  search: {
    middlewares: [
      stripSearchParams({ period: '30d', from: '', to: '', job: '' }),
    ],
  },
  loaderDeps: ({ search }) => search,
  loader: ({ context: { queryClient }, deps }) =>
    Promise.all([
      queryClient.ensureQueryData(reportQuery(deps)),
      queryClient.ensureQueryData(jobStagesQuery),
    ]),
  head: () => ({ meta: [{ title: 'Reports · HirePug' }] }),
  component: Reports,
})

type Report = Awaited<ReturnType<typeof getReport>>

function Reports() {
  const filter = Route.useSearch()
  const { data: report, isPlaceholderData } = useQuery(reportQuery(filter))
  if (!report) return <PageTitle>Reports</PageTitle>
  const { range, numbers, sources } = report
  const when =
    filter.period === 'custom'
      ? `from ${dayRange(range.from, range.to)}`
      : `in the ${periods[filter.period].toLowerCase()}`
  return (
    <>
      <PageHeader
        title="Reports"
        description={
          // Asks for little width, so the menus stay beside the title, and
          // then fills what they leave.
          <span className="block w-60 min-w-full wrap-anywhere">
            {summary(numbers, when, sources)}
          </span>
        }
        actions={<Filters filter={filter} />}
      />
      {filter.period === 'custom' && <Dates filter={filter} range={range} />}
      <div
        className={`flex flex-col gap-8 transition-opacity ${isPlaceholderData ? 'opacity-60' : ''}`}
      >
        <Numbers report={report} />
        <OverTime report={report} />
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-x-10 gap-y-9">
          <Bars report={report} oneJob={filter.job !== ''} />
        </div>
      </div>
    </>
  )
}

const selectClass = `${nativeSelectClass} max-w-full rounded-full`

function Filters({ filter }: { filter: ReportFilter }) {
  const navigate = Route.useNavigate()
  const { data: jobs } = useSuspenseQuery(jobStagesQuery)
  const change = (changes: Partial<ReportFilter>) =>
    navigate({ search: (previous) => ({ ...previous, ...changes }) })
  return (
    <>
      <select
        aria-label="Period"
        // As wide as the chosen period, so both menus fit beside the title.
        className={`${selectClass} field-sizing-content`}
        value={filter.period}
        onChange={(event) => {
          const period = event.target.value as ReportFilter['period']
          // A custom period starts as the one shown.
          void change(
            period === 'custom' ? { period } : { period, from: '', to: '' },
          )
        }}
      >
        {Object.entries(periods).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <select
        aria-label="Job"
        className={selectClass}
        value={filter.job}
        onChange={(event) => change({ job: event.target.value })}
      >
        <option value="">All jobs</option>
        {jobs
          .filter((job) => !job.isSample)
          .map(({ id, title }) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
      </select>
    </>
  )
}

function Dates({
  filter,
  range,
}: {
  filter: ReportFilter
  range: Report['range']
}) {
  const navigate = Route.useNavigate()
  const dateField = (name: 'from' | 'to', label: string) => (
    <Field
      // Dates out of range are corrected, which the field must show.
      key={name + range[name] + filter[name]}
      label={label}
      name={name}
      type="date"
      required
      min={EARLIEST_DAY}
      defaultValue={range[name]}
    />
  )
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        void navigate({
          search: (previous) => ({
            ...previous,
            from: String(data.get('from')),
            to: String(data.get('to')),
          }),
        })
      }}
    >
      {dateField('from', 'From')}
      {dateField('to', 'To')}
      <Button variant="outline">Apply</Button>
    </form>
  )
}

const formatCount = (value: number) => value.toLocaleString('en-US')

function Numbers({ report: { numbers } }: { report: Report }) {
  const figures = [
    ['Applications', formatCount(numbers.applications)],
    ['Hires', formatCount(numbers.hires)],
    ['Rejections', formatCount(numbers.rejections)],
    [
      'Average time to hire',
      numbers.daysToHire === null ? '–' : formatDays(numbers.daysToHire),
    ],
    [
      'Average time to first reply',
      numbers.daysToReply === null ? '–' : formatWait(numbers.daysToReply),
    ],
    ['Open jobs now', formatCount(numbers.openJobs)],
  ] as const
  return (
    <div className="flex flex-col gap-3.5">
      <dl className="flex flex-wrap gap-x-6 gap-y-5 sm:grid sm:grid-cols-2 lg:grid-cols-3">
        {figures.map(([label, value]) => (
          <div
            key={label}
            className={`flex basis-[130px] flex-col-reverse justify-end gap-1 ${label.startsWith('Average') ? 'grow-[1.35]' : 'grow'}`}
          >
            <dt className="text-[15px] text-muted-foreground">{label}</dt>
            <dd className="text-4xl leading-[1.1] font-bold tracking-[-0.03em] whitespace-nowrap">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-sm text-muted-foreground">
        Hires, rejections and first replies count on the day they happened. Days
        are in UTC.
      </p>
    </div>
  )
}

function OverTime({ report }: { report: Report }) {
  const { range, overTime, today } = report
  const { step } = range
  // Today would look like a drop until it is over.
  const partial = step === 'day' && overTime.at(-1)?.day === today
  const rows = partial ? overTime.slice(0, -1) : overTime
  const withYear = range.from.slice(0, 4) !== range.to.slice(0, 4)
  const short = (day: string) =>
    step === 'month' ? formatMonth(new Date(day)) : shortDay(day, withYear)
  // Without the year of a week, which the description has: with it, the text is
  // wider than a phone.
  const tip = (value: number, day: string) =>
    `${formatCount(value)} ${value === 1 ? 'application' : 'applications'} ${
      { day: 'on', week: 'in the week from', month: 'in' }[step]
    } ${step === 'week' ? shortDay(day) : short(day)}`
  const points = rows.map((row) => ({
    value: row.applications,
    label: short(row.day),
    tip: tip(row.applications, row.day),
  }))
  const to = partial ? (rows.at(-1)?.day ?? range.to) : range.to
  return (
    <ChartSection
      title="Applications over time"
      description={`Per ${step}, from ${dayRange(range.from, to)}.${partial ? ' Today is added once the day is over.' : ''}`}
      empty={rows.length === 0}
      table={
        <div
          tabIndex={0}
          role="region"
          aria-label={`Applications per ${step}`}
          className="max-h-[314px] overflow-y-auto pr-4"
        >
          <DataTable
            columns={[
              { day: 'Day', week: 'Week from', month: 'Month' }[step],
              'Applications',
            ]}
            widths={[70, 30]}
            rows={[...overTime]
              .reverse()
              .map((row) => [
                row.day === today && partial
                  ? `${short(row.day)} (today so far)`
                  : short(row.day),
                formatCount(row.applications),
              ])}
          />
        </div>
      }
    >
      <LineChart label={chartLabel(step, points)} points={points} />
    </ChartSection>
  )
}

/** Such as "Applications per day. Most days had 6 to 12. The highest: …". */
function chartLabel(step: string, points: { value: number; tip: string }[]) {
  const sorted = points.map((point) => point.value).sort((a, b) => a - b)
  const at = (share: number) => sorted[Math.round(share * (sorted.length - 1))]
  const [highest, next] = [...points].sort((a, b) => b.value - a.value)
  if (!highest?.value) return `Applications per ${step}. None in this period.`
  const most = at(0.1) === at(0.9) ? `${at(0.1)}` : `${at(0.1)} to ${at(0.9)}`
  return `Applications per ${step}. Most ${step}s had ${most}. The highest: ${highest.tip}${next?.value ? `, then ${next.tip}` : ''}.`
}

const kindNames: Record<string, string> = {
  applied: 'Applied',
  in_progress: 'In progress',
  offer: 'Offer',
  hired: 'Hired',
}
const ofThose: Record<string, string> = {
  applied: 'who applied',
  in_progress: 'in progress',
  offer: 'with an offer',
}

/** How many jobs "Job views" shows at first. */
const SHOWN_JOBS = 10

function Bars({ report, oneJob }: { report: Report; oneJob: boolean }) {
  const { stages, stageDays, origins, sources, numbers, jobViews } = report
  const hydrated = useHydrated()
  const [allJobs, setAllJobs] = useState(false)
  const shownJobs = allJobs ? jobViews : jobViews.slice(0, SHOWN_JOBS)
  // Stages of one job have their own names; all jobs are compared by kind.
  const stageName = (stage: string) =>
    oneJob ? stage : (kindNames[stage] ?? stage)
  const first = stages[0]?.reached ?? 0
  const note = (index: number) => {
    const previous = stages[index - 1]
    if (!previous?.reached) return undefined
    const those = oneJob
      ? index === 1
        ? 'who applied'
        : `who got to ${previous.stage}`
      : ofThose[previous.stage]
    return `${percent(stages[index]!.reached, previous.reached)} of those ${those}`
  }
  return (
    <>
      <ChartSection
        title="Candidates per stage"
        description="How far the applications in this period have got."
        empty={first === 0}
        table={
          <DataTable
            columns={['Stage', 'Applications', 'Of all']}
            widths={[44, 32, 24]}
            rows={stages.map((row) => [
              stageName(row.stage),
              formatCount(row.reached),
              percent(row.reached, first),
            ])}
          />
        }
      >
        <BarList
          rows={stages.map((row, index) => ({
            label: stageName(row.stage),
            value: row.reached,
            text: formatCount(row.reached),
            note: note(index),
          }))}
        />
      </ChartSection>
      <ChartSection
        title="Average time in each stage"
        description="For applications in this period that have left the stage."
        empty={stageDays.length === 0}
        table={
          <DataTable
            columns={['Stage', 'Days']}
            widths={[60, 40]}
            rows={stageDays.map((row) => [
              stageName(row.stage),
              roundDays(row.days),
            ])}
          />
        }
      >
        <BarList
          rows={stageDays.map((row) => ({
            label: stageName(row.stage),
            value: row.days,
            text: formatDays(row.days),
          }))}
        />
      </ChartSection>
      <Shares
        title="Applied or sourced"
        description="Whether people applied themselves, or your team added them."
        column="Origin"
        total={numbers.applications}
        rows={keysOf(applicationOrigins).map((origin) => ({
          label: applicationOrigins[origin],
          applications: origins[origin],
        }))}
      />
      <Shares
        title="Sources"
        description="Where the applications in this period came from."
        column="Source"
        total={numbers.applications}
        rows={sources.map(({ name, applications }) => ({
          label: name ?? ADDED_BY_TEAM,
          applications,
        }))}
      />
      <ChartSection
        title="Job views"
        description="How often each job's page was opened, and how many people applied. Known bots do not count."
        empty={jobViews.length === 0}
        table={
          <DataTable
            columns={['Job', 'Views', 'Applied', 'Rate']}
            widths={[40, 20, 24, 16]}
            rows={shownJobs.map(({ title, views, applied }) => [
              title,
              formatCount(views),
              formatCount(applied),
              applied > views ? '–' : percent(applied, views),
            ])}
          />
        }
        more={
          jobViews.length > SHOWN_JOBS && (
            <Button
              variant="link"
              className="self-start"
              aria-expanded={allJobs}
              disabled={!hydrated}
              onClick={(event) => {
                if (allJobs)
                  keepInPlace(event.currentTarget, () => setAllJobs(false))
                else setAllJobs(true)
              }}
            >
              {allJobs
                ? 'Show less'
                : `Show all ${formatCount(jobViews.length)} jobs`}
            </Button>
          )
        }
      >
        <BarList
          rows={shownJobs.map(({ title, views, applied }) => ({
            label: title,
            value: views,
            text: formatCount(views),
            // People can have opened the page before the period.
            note: `${formatCount(applied)} applied${applied > views ? '' : `, ${percent(applied, views)} of views`}`,
          }))}
        />
      </ChartSection>
    </>
  )
}

/** How the applications of the period divide up. */
function Shares({
  title,
  description,
  column,
  total,
  rows,
}: {
  title: string
  description: string
  column: string
  total: number
  rows: { label: string; applications: number }[]
}) {
  return (
    <ChartSection
      title={title}
      description={description}
      empty={total === 0}
      table={
        <DataTable
          columns={[column, 'Applications', 'Share']}
          widths={[44, 32, 24]}
          rows={rows.map((row) => [
            row.label,
            formatCount(row.applications),
            percent(row.applications, total),
          ])}
        />
      }
    >
      <BarList
        rows={rows.map((row) => ({
          label: row.label,
          value: row.applications,
          text: formatCount(row.applications),
          note: `${percent(row.applications, total)} of applications`,
        }))}
      />
    </ChartSection>
  )
}

/** A chart with a button that swaps it for a table of the same numbers. */
function ChartSection({
  title,
  description,
  empty,
  table,
  more,
  children,
}: {
  title: string
  description: string
  empty: boolean
  table: ReactNode
  /** Below the chart, and below the table. */
  more?: ReactNode
  children: ReactNode
}) {
  const [asTable, setAsTable] = useState(false)
  return (
    <section className="flex min-w-0 flex-col gap-5 border-t-[1.5px] border-foreground pt-[18px]">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <h2 className="text-xl leading-tight font-bold tracking-[-0.01em]">
            {title}
          </h2>
          <p className="text-[15px] leading-[1.4] text-pretty text-muted-foreground">
            {description}
          </p>
        </div>
        {!empty && (
          <Button
            variant="secondary"
            size="sm"
            className="px-4 text-[15px]"
            aria-label={`Switch ${title} between chart and table`}
            onClick={() => setAsTable(!asTable)}
          >
            {asTable ? 'Chart' : 'Table'}
          </Button>
        )}
      </div>
      {empty ? (
        <p className="text-muted-foreground">
          Nothing to show for this period.
        </p>
      ) : asTable ? (
        table
      ) : (
        children
      )}
      {more}
    </section>
  )
}

/** The first column names each row. */
function DataTable({
  columns,
  widths,
  rows,
}: {
  columns: string[]
  widths: number[]
  rows: string[][]
}) {
  const cell = 'border-b border-border py-[9px]'
  return (
    <table className="w-full border-separate border-spacing-0 [&_tbody_tr:last-child>*]:border-b-0">
      <thead>
        <tr>
          {columns.map((column, index) => (
            <th
              key={column}
              scope="col"
              className={`border-b border-input py-2 text-sm font-semibold ${index ? 'text-right' : 'text-left'}`}
              style={{ width: `${widths[index]}%` }}
            >
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, ...values], rowIndex) => (
          // Two stages can have the same name.
          <tr key={rowIndex}>
            <th
              scope="row"
              className={`${cell} text-left font-medium wrap-anywhere`}
            >
              {name}
            </th>
            {values.map((value, index) => (
              <td
                key={index}
                className={`${cell} text-right whitespace-nowrap`}
              >
                {value}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
