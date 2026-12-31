import { Link, useHydrated } from '@tanstack/react-router'
import { cn } from 'cn'
import { Check, ChevronDown } from 'lucide-react'
import { useRef, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import { useAction } from '#/components/actions.tsx'
import {
  BulkEmailDialog,
  usePreparedEmail,
} from '#/components/bulk-email-dialog.tsx'
import { ExportMenu } from '#/components/export-menu.tsx'
import { nativeSelectClass } from '#/components/form.tsx'
import { CandidateAvatar } from '#/components/candidate-avatar.tsx'
import { EmptyState, LoadingPart, Pages } from '#/components/page.tsx'
import { RejectDialog } from '#/components/reject-dialog.tsx'
import { SearchBox } from '#/components/search-box.tsx'
import { nameId, stageMenuId } from '#/components/stage-change.tsx'
import type { Stage, StageChanges } from '#/components/stage-change.tsx'
import { TagList, TagPicker, TagPopover, choiceOf } from '#/components/tags.tsx'
import { StageDot } from '#/components/stage-dot.tsx'
import { formatAgo, formatDate, useTimeZone } from '#/components/time.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#/components/ui/table.tsx'
import { PAGE_SIZE, applicationStatuses } from '#/lib/application.ts'
import type { ApplicationFilter, ApplicationStatus } from '#/lib/application.ts'
import type { ApplicationSort } from '#/lib/application-sort.ts'
import { bulkSentText, withAutomaticEmails } from '#/lib/email-limit.ts'
import { changeApplications } from '#/lib/functions/applications.ts'
import type {
  ApplicationChange,
  listApplications,
} from '#/lib/functions/applications.ts'
import { sendBulkEmail } from '#/lib/functions/emails.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { tagCandidates } from '#/lib/functions/tags.ts'
import { addToPool } from '#/lib/functions/talent-pool.ts'
import type { Tag } from '#/lib/functions/tags.ts'
import { stageHint } from '#/lib/pipeline.ts'

type Result = Awaited<ReturnType<typeof listApplications>>
type Row = Result['rows'][number]

/** A grey pill for applications that ended, a blue one for active ones. */
export function StatusBadge({ status }: { status: ApplicationStatus }) {
  return (
    <span
      className={cn(
        'rounded-xl px-2.5 py-0.5 text-sm font-semibold whitespace-nowrap',
        status === 'active' ? 'bg-tint-strong text-link' : 'bg-ended',
      )}
    >
      {applicationStatuses[status]}
    </span>
  )
}

/** A filter menu that looks like a pill, blue while it filters. */
export function FilterSelect({
  label,
  value,
  onChange,
  title,
  className,
  children,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  /** Of what is chosen, when it can be cut. */
  title?: string
  className?: string
  children: ReactNode
}) {
  return (
    <select
      aria-label={label}
      title={title}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className={cn(
        nativeSelectClass,
        // On a wide screen, menus with long names share what the others leave.
        'max-w-full min-w-28 rounded-full xl:max-w-max xl:flex-1',
        value && 'bg-tint-strong',
        className,
      )}
    >
      {children}
    </select>
  )
}

/** Of the search above a table, to give it the focus. */
export const searchId = 'application-search'

/** The search, the stage and the status, with more filters in between. */
export function ApplicationFilters({
  filter,
  onFilter,
  stageNames,
  onClear,
  children,
}: {
  filter: ApplicationFilter
  onFilter: (changes: Partial<ApplicationFilter>) => void
  stageNames: string[]
  /** Shows "Clear filters", which always keeps its room. */
  onClear?: (click: MouseEvent) => void
  children?: ReactNode
}) {
  return (
    // Everything keeps its place when a filter is chosen. On a wide screen it is
    // always one line.
    <div className="flex flex-wrap items-center gap-3 xl:flex-nowrap">
      <SearchBox
        id={searchId}
        label="Search by name or email"
        // On that line, it gets what the menus leave.
        className="xl:min-w-0"
        value={filter.q}
        onSearch={(q) => onFilter({ q, page: 1 })}
      />
      {children}
      <FilterSelect
        label="Stage"
        // Its own width, because the names change with the job. On a phone, half
        // a line.
        className="w-[min(11rem,50%-0.375rem)] xl:max-w-44 xl:flex-none"
        value={filter.stage}
        onChange={(stage) => onFilter({ stage, page: 1 })}
      >
        <option value="">All stages</option>
        {stageNames.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </FilterSelect>
      {/* Together, so that the room for the button is never an empty line. */}
      <div className="flex shrink-0 items-center gap-3">
        <FilterSelect
          label="Status"
          value={filter.status}
          onChange={(status) =>
            onFilter({ status: status as ApplicationFilter['status'], page: 1 })
          }
        >
          <option value="">All statuses</option>
          {Object.entries(applicationStatuses).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </FilterSelect>
        <ClearFilters onClear={onClear} />
      </div>
    </div>
  )
}

/** Always keeps its room. */
export const ClearFilters = ({
  onClear,
}: {
  /** Undefined: there is no filter. */
  onClear?: (click: MouseEvent) => void
}) => (
  <Button
    variant="link"
    className={cn('px-2', !onClear && 'invisible')}
    onClick={onClear}
  >
    Clear filters
  </Button>
)

const columns = {
  name: 'Name',
  job: 'Job',
  stage: 'Stage',
  applied: 'Applied',
  source: 'Source',
}

/** The stage of someone in the pipeline, as a menu that moves them. */
function StageMenu({
  row,
  who,
  stages,
  changes: { change, saving, focusMenu },
}: {
  row: Row
  who: string
  stages: Stage[]
  changes: StageChanges
}) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const changed = useRef(false)
  const busy = saving.includes(row.id)
  return (
    <DropdownMenu
      modal={false}
      open={open}
      onOpenChange={(next) => {
        if (next) changed.current = false
        setOpen(next && !busy)
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={button}
          id={stageMenuId(row.id)}
          variant="ghost"
          size="sm"
          aria-label={`${row.stage}, stage of ${who}`}
          // Not disabled, which would lose the focus.
          aria-disabled={busy}
          // Above the link that covers the row, also before the page is ready, when
          // a click would go through to it. Dimmed when saving takes long.
          className="relative z-10 -ml-3.5 max-w-64 min-w-0 shrink px-3 text-base font-normal transition hover:bg-tint-strong disabled:pointer-events-auto disabled:hover:bg-transparent aria-disabled:opacity-50 aria-disabled:delay-300"
        >
          <StageDot
            kind={row.stageKind}
            position={stages.findIndex((stage) => stage.id === row.stageId)}
          />
          <span className="truncate">{row.stage}</span>
          <ChevronDown aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        // The button's own id replaces the one the menu would look for.
        aria-labelledby={stageMenuId(row.id)}
        className="max-w-[min(24rem,var(--radix-dropdown-menu-content-available-width))]"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          // Someone can be in another field before the menu has faded out.
          if (button.current && document.activeElement === document.body) {
            if (changed.current) focusMenu(button.current)
            else button.current.focus({ preventScroll: true })
          }
        }}
      >
        {stages.map((stage, position) => (
          <DropdownMenuItem
            key={stage.id}
            onSelect={() => {
              if (stage.id === row.stageId) return
              changed.current = true
              change({ card: row, to: stage })
            }}
          >
            <StageDot kind={stage.kind} position={position} />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {stage.name}
            </span>
            {stage.id === row.stageId && (
              <Check className="ml-auto" aria-label="Current" />
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Of the name in a `PersonCell`. The link covers the row. The margin leaves room
 * for the focus ring when the table scrolls to it. */
export const personLinkClass =
  'min-w-0 scroll-m-2 text-[17px] font-semibold break-words after:absolute after:inset-0 hover:text-primary'

/** The first cell in a row about a person. */
export function PersonCell({
  row,
  link,
  canTag,
  onTagsClose,
  children,
}: {
  row: Pick<Row, 'candidateId' | 'fullName' | 'email' | 'tags'>
  /** The name, with `personLinkClass`. */
  link: ReactNode
  canTag: boolean
  onTagsClose?: () => void
  children?: ReactNode
}) {
  return (
    <th scope="row" className="py-2.5 pr-3 text-left font-normal">
      <div className="flex items-center gap-3.5">
        <CandidateAvatar id={row.candidateId} />
        <div className="grid min-w-0 gap-px">
          <div className="flex items-center">
            {link}
            {canTag && (
              <TagPicker
                candidateId={row.candidateId}
                name={row.fullName}
                tags={row.tags}
                onClose={onTagsClose}
                // Above the link that covers the row, and no higher than the
                // name.
                className="relative z-10 -my-2.5 -mr-3 -ml-1"
              />
            )}
          </div>
          <span className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {row.email}
          </span>
          {children}
          {row.tags.length > 0 && (
            <div className="mt-1 min-w-0">
              <TagList tags={row.tags} max={3} />
            </div>
          )}
        </div>
      </div>
    </th>
  )
}

/** The rows of applications, of all jobs (with a Job column) or of one. */
export function ApplicationRows({
  rows,
  steps,
  allJobs,
  sort,
  onSort,
  picked,
  onPick,
  stagesOf,
  changes,
  onTagsClose,
}: {
  rows: Row[]
  /** All matching applications, to step through on an application's page. */
  steps?: string[]
  /** Shows the job, and links each name to the candidate, not to the
   * application. */
  allJobs?: boolean
  sort?: ApplicationSort
  /** Turns the headers into buttons. */
  onSort?: (sort: ApplicationSort) => void
  /** Turns on the checkboxes. */
  picked?: ReadonlySet<string>
  onPick?: (ids: string[], on: boolean) => void
  /** The stages of the row's job, in order. Undefined where the viewer may not
   * move people. */
  stagesOf: (row: Row) => Stage[] | undefined
  changes: StageChanges
  /** After someone looked at or changed the tags in a row. */
  onTagsClose?: (row: Row) => void
}) {
  const timeZone = useTimeZone()
  const hydrated = useHydrated()
  const shown = Object.entries(columns).filter(
    ([key]) => allJobs || key !== 'job',
  ) as [ApplicationSort['by'], string][]
  const widths = allJobs
    ? { name: 'w-[28%]', job: 'w-[22%]', stage: 'w-[20%]', applied: 'w-[13%]' }
    : {}
  return (
    <Table className={allJobs ? 'min-w-[920px] table-fixed' : 'min-w-[640px]'}>
      <TableHeader>
        <TableRow>
          {picked && onPick && (
            <TableHead className="w-8">
              <input
                type="checkbox"
                aria-label="Select all on this page"
                className="size-4 align-middle accent-primary"
                checked={rows.every((row) => picked.has(row.id))}
                onChange={(event) =>
                  onPick(
                    rows.map((row) => row.id),
                    event.target.checked,
                  )
                }
              />
            </TableHead>
          )}
          {shown.map(([key, label]) => {
            const on = sort?.by === key
            return (
              <TableHead
                key={key}
                className={widths[key as keyof typeof widths]}
                aria-sort={
                  !onSort
                    ? undefined
                    : !on
                      ? 'none'
                      : sort.dir === 'asc'
                        ? 'ascending'
                        : 'descending'
                }
              >
                {onSort ? (
                  <button
                    type="button"
                    className="flex min-h-11 items-center gap-1.5 font-semibold"
                    onClick={() =>
                      onSort({
                        by: key,
                        dir: on
                          ? sort.dir === 'asc'
                            ? 'desc'
                            : 'asc'
                          : key === 'applied'
                            ? 'desc'
                            : 'asc',
                      })
                    }
                  >
                    {label}
                    <span aria-hidden className="text-xs text-primary">
                      {on && (sort.dir === 'asc' ? '▲' : '▼')}
                    </span>
                  </button>
                ) : (
                  label
                )}
              </TableHead>
            )
          })}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => {
          const stages =
            row.status === 'active' || row.status === 'hired'
              ? stagesOf(row)
              : undefined
          return (
            <TableRow
              key={row.id}
              className="relative"
              data-state={picked?.has(row.id) ? 'selected' : undefined}
            >
              {picked && onPick && (
                <TableCell>
                  <input
                    type="checkbox"
                    aria-label={`Select ${row.fullName}`}
                    // Above the link that covers the row.
                    className="relative z-10 size-4 align-middle accent-primary"
                    checked={picked.has(row.id)}
                    onChange={(event) => onPick([row.id], event.target.checked)}
                  />
                </TableCell>
              )}
              <PersonCell
                row={row}
                canTag={row.canTag}
                onTagsClose={onTagsClose && (() => onTagsClose(row))}
                link={
                  <Link
                    id={nameId(row.id)}
                    {...(allJobs
                      ? {
                          to: '/dashboard/candidates/$candidateId',
                          params: { candidateId: row.candidateId },
                        }
                      : {
                          to: '/dashboard/applications/$applicationId',
                          params: { applicationId: row.id },
                          state: { steps },
                        })}
                    className={personLinkClass}
                  >
                    {row.fullName}
                  </Link>
                }
              >
                {row.hasNewEmail && <Badge className="mt-1">New email</Badge>}
              </PersonCell>
              {allJobs && (
                <TableCell className="py-2.5 whitespace-normal">
                  {row.jobTitle}
                </TableCell>
              )}
              <TableCell className="py-2.5 whitespace-normal">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {stages ? (
                    <StageMenu
                      row={row}
                      stages={stages}
                      changes={changes}
                      who={`${row.fullName}${allJobs ? `, ${row.jobTitle}` : ''}`}
                    />
                  ) : (
                    <span className="flex min-w-0 items-center gap-2">
                      <StageDot
                        kind={row.stageKind}
                        position={row.stagePosition}
                      />
                      {/* Only a word longer than this breaks. */}
                      <span className="max-w-64 min-w-0 break-words">
                        {row.stage}
                      </span>
                    </span>
                  )}
                  {row.status !== 'active' && (
                    <StatusBadge status={row.status} />
                  )}
                </div>
              </TableCell>
              <TableCell className="py-2.5">
                {/* As wide on every day, so that no other column changes when the
                    browser fills in the viewer's. */}
                <div className="grid min-w-23 gap-px">
                  {/* The server's text can be from before midnight, and React
                      keeps it. A new key replaces it. */}
                  <span key={String(hydrated)} suppressHydrationWarning>
                    {formatAgo(row.appliedAt, timeZone)}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {formatDate(row.appliedAt, timeZone)}
                  </span>
                </div>
              </TableCell>
              {/* Room for a long word. Only a longer one breaks. */}
              <TableCell className="min-w-39 py-2.5 wrap-anywhere whitespace-normal text-muted-foreground">
                {row.source}
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

/** What a tab without people says. */
function emptyTab(
  tab: string,
  canWork: boolean,
  stage?: Stage,
): [string, string?] {
  if (stage) return [`Nobody is in ${stage.name}`, stageHint(stage, canWork)]
  if (tab === 'rejected') {
    return ['Nobody was rejected', 'Rejected people go here.']
  }
  if (tab === 'withdrawn') {
    return ['Nobody withdrew', 'Withdrawn people go here.']
  }
  return [
    'Nobody is in process',
    'New applicants show up here, until they are hired, rejected or withdrawn.',
  ]
}

/** The people in a tab of a job's table, with a search, pages and bulk
 * actions. */
export function ApplicationTable({
  filter,
  tab,
  onFilter,
  result: { rows, ids: steps, total, page, pages },
  loading,
  stages,
  canWork,
  jobId,
  isSample,
  changes,
}: {
  filter: ApplicationFilter
  tab: string
  onFilter: (changes: { q?: string; page: number }) => void
  result: Result
  /** The result is still that of the tab, search or page before. */
  loading: boolean
  /** The stages of the job. */
  stages: Stage[]
  /** Whether the viewer may move and reject people. */
  canWork: boolean
  jobId: string
  /** The sample job is not exported, and nobody in it gets an email. */
  isSample: boolean
  changes: StageChanges
}) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const bulk = canWork && rows.length > 0
  // Who the open dialog for an email is for. It stays when they all leave the
  // tab in the meantime, or its text would be lost.
  const [writing, setWriting] = useState<string[]>()
  // People who left the pipeline can only get a tag or an email, or be added to
  // the talent pool.
  // Not by the tab, which changes before the rows do.
  const canMove = rows.every(
    ({ status }) => status === 'active' || status === 'hired',
  )
  // Only rows that are still on the page.
  const selected = bulk ? rows.filter((row) => picked.has(row.id)) : []
  const first = (page - 1) * PAGE_SIZE
  const [emptyTitle, emptyText] = filter.q
    ? ['No matches', 'Nobody in this tab matches your search.']
    : emptyTab(
        tab,
        canWork,
        stages.find((stage) => stage.id === tab),
      )

  function pick(ids: string[], on: boolean) {
    setPicked((before) => {
      const next = new Set(before)
      for (const id of ids) {
        if (on) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SearchBox
          id={searchId}
          label="Search by name or email"
          value={filter.q}
          onSearch={(q) => onFilter({ q, page: 1 })}
        />
        {!isSample && <ExportMenu filter={filter} jobId={jobId} tab={tab} />}
      </div>
      <p aria-live="polite" className="sr-only">
        {loading && 'Loading…'}
      </p>
      {/* Nobody can change people who are not in the chosen tab. */}
      <div
        inert={loading}
        aria-busy={loading}
        className={cn(
          'flex flex-col gap-6 transition-opacity',
          // Not "Loading…" itself, which would be hard to read.
          rows.length > 0 && 'aria-busy:opacity-50 aria-busy:delay-300',
        )}
      >
        {(bulk || writing) && (
          <BulkActions
            people={selected}
            canMove={canMove}
            stages={stages}
            canEmail={!isSample}
            writing={writing}
            onWrite={setWriting}
            // A move still being saved would bring its note back.
            disabled={changes.saving.length > 0}
            onChange={changes.clear}
            onDone={(ids) => pick(ids, false)}
          />
        )}
        {rows.length === 0 && loading ? (
          <LoadingPart />
        ) : rows.length === 0 ? (
          <EmptyState title={emptyTitle}>{emptyText}</EmptyState>
        ) : (
          <ApplicationRows
            rows={rows}
            steps={steps}
            picked={bulk ? picked : undefined}
            onPick={pick}
            stagesOf={() => (canWork ? stages : undefined)}
            changes={changes}
          />
        )}
      </div>
      <Pages
        {...{ first, total, page, pages }}
        shown={rows.length}
        loading={loading}
        onPage={(next) => onFilter({ page: next })}
      />
    </>
  )
}

const candidates = (count: number) =>
  count === 1 ? '1 candidate' : `${count} candidates`

function BulkActions({
  people: selected,
  canMove,
  stages,
  canEmail,
  writing,
  onWrite,
  disabled,
  onChange,
  onDone,
}: {
  people: Row[]
  /** Whether they are in the pipeline, to move and reject them. */
  canMove: boolean
  stages: Stage[]
  canEmail: boolean
  /** Who the open dialog for an email is for. */
  writing?: string[]
  onWrite: (ids?: string[]) => void
  disabled: boolean
  onChange: () => void
  /** Gets the people it was for. More can be ticked by then. */
  onDone: (ids: string[]) => void
}) {
  const run = useAction(jobsKey)
  const ids = selected.map((row) => row.id)
  const [choosing, setChoosing] = useState(false)
  const [tagging, setTagging] = useState(false)
  // Who the open dialog is for.
  const [rejecting, setRejecting] = useState<string[]>()
  const rejectButton = useRef<HTMLButtonElement>(null)
  const emailButton = useRef<HTMLButtonElement>(null)
  usePreparedEmail(canEmail && ids.length > 0)
  // Until the table has reloaded, these people are still in it.
  const [changing, setChanging] = useState(false)
  const locked = disabled || changing || ids.length === 0
  // Not disabled, which would lose the focus.
  const whileLocked =
    'transition aria-disabled:pointer-events-none aria-disabled:delay-300'
  // Grey already, so not dimmed as well before the page is ready.
  const greyWhileLocked = `${whileLocked} disabled:opacity-100 aria-disabled:bg-idle aria-disabled:text-muted-foreground`

  const start = () => {
    // Before too: undoing during the change could revert it.
    onChange()
    setChanging(true)
  }
  const change = (people: string[], what: ApplicationChange) => {
    start()
    return changeApplications({ data: { ids: people, change: what } })
  }
  const ended = () => {
    onChange()
    setChanging(false)
  }
  /** Reloads the table after a change and says how it went. */
  const report = async (
    people: string[],
    saved: ReturnType<typeof changeApplications>,
    done: string,
  ) => {
    const worked = await run(
      () => saved,
      ({ changed, automatic }) =>
        withAutomaticEmails(
          changed === people.length
            ? `${candidates(changed)} ${done}`
            : `${changed} of ${candidates(people.length)} ${done}. The others did not need it, or are rejected or withdrawn.`,
          automatic,
        ),
    )
    ended()
    if (worked) onDone(people)
  }
  /** The same for an email. Who did not get it stays selected. */
  const reportSent = async (
    people: string[],
    saved: ReturnType<typeof sendBulkEmail>,
  ) => {
    await run(
      () => saved,
      ({ queued, notSent }) => bulkSentText(queued, notSent.length),
      ({ queued }) => queued === 0,
    )
    const { notSent } = await saved
    ended()
    onDone(people.filter((id) => !notSent.includes(id)))
  }
  const addTag = async (tag: Tag) => {
    setTagging(false)
    // They can have left the table while the list was open.
    if (ids.length === 0) return
    start()
    const candidateIds = selected.map((row) => row.candidateId)
    const worked = await run(
      () => tagCandidates({ data: { candidateIds, tag: choiceOf(tag) } }),
      ({ name, added }) =>
        added === ids.length
          ? `${candidates(added)} tagged ${name}`
          : `${added} of ${candidates(ids.length)} tagged ${name}. The others had it already.`,
    )
    ended()
    if (worked) onDone(ids)
  }
  const pool = async () => {
    if (locked) return
    start()
    const candidateIds = selected.map((row) => row.candidateId)
    const worked = await run(
      () => addToPool({ data: { candidateIds } }),
      (added) =>
        added === ids.length
          ? `${candidates(added)} added to the talent pool`
          : `${added} of ${candidates(ids.length)} added to the talent pool. The others were in it already.`,
    )
    ended()
    if (worked) onDone(ids)
  }

  return (
    <div
      role="group"
      aria-label="Selected candidates"
      className="flex flex-wrap items-center gap-3 rounded-3xl bg-tint py-1 pr-1 pl-[18px] font-semibold max-sm:py-3"
    >
      {/* On a phone always above the buttons, and as wide for any number, so that
          the bar keeps its height. */}
      <span className="min-w-46 max-sm:basis-full">
        {ids.length > 0 ? candidates(ids.length) : 'Nobody'} selected
      </span>
      {canMove && (
        <DropdownMenu
          open={choosing}
          onOpenChange={(next) => setChoosing(next && !locked)}
        >
          <DropdownMenuTrigger asChild>
            <Button
              variant="secondary"
              size="sm"
              className={greyWhileLocked}
              aria-disabled={locked}
            >
              Move to…
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="max-w-[min(24rem,var(--radix-dropdown-menu-content-available-width))]"
          >
            {stages.map((stage) => (
              <DropdownMenuItem
                key={stage.id}
                onSelect={() => {
                  // They can have left the table while the menu was open.
                  if (ids.length === 0) return
                  void report(
                    ids,
                    change(ids, { action: 'move', stageId: stage.id }),
                    `moved to ${stage.name}`,
                  )
                }}
              >
                <span className="min-w-0 wrap-anywhere">{stage.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <TagPopover
        label="Add tag"
        open={tagging}
        onOpenChange={(next) => setTagging(next && !locked)}
        onChoose={addTag}
        button={
          <Button
            variant="secondary"
            size="sm"
            className={greyWhileLocked}
            aria-disabled={locked}
          >
            Add tag…
          </Button>
        }
      />
      {canEmail && (
        <Button
          ref={emailButton}
          variant="secondary"
          size="sm"
          className={greyWhileLocked}
          aria-disabled={locked}
          onClick={() => {
            if (!locked) onWrite(ids)
          }}
        >
          Send email…
        </Button>
      )}
      <Button
        variant="secondary"
        size="sm"
        className={greyWhileLocked}
        aria-disabled={locked}
        onClick={pool}
      >
        Add to talent pool
      </Button>
      {canMove && (
        <Button
          ref={rejectButton}
          variant="destructive-outline"
          size="sm"
          className={`${whileLocked} aria-disabled:opacity-50`}
          aria-disabled={locked}
          onClick={() => {
            if (!locked) setRejecting(ids)
          }}
        >
          Reject…
        </Button>
      )}
      {writing && (
        <BulkEmailDialog
          count={writing.length}
          who={candidates(writing.length)}
          onSend={async (email) => {
            start()
            const saved = sendBulkEmail({
              data: { applicationIds: writing, ...email },
            })
            try {
              await saved
            } catch (error) {
              ended()
              throw error
            }
            void reportSent(writing, saved)
          }}
          onClose={() => onWrite(undefined)}
          onFocusBack={() =>
            // The bar is gone when nobody is left in the tab.
            (emailButton.current ?? document.getElementById(searchId))?.focus({
              preventScroll: true,
            })
          }
        />
      )}
      {rejecting && (
        <RejectDialog
          who={candidates(rejecting.length)}
          canEmail={canEmail}
          returnFocus={rejectButton}
          onReject={async (what) => {
            const saved = change(rejecting, what)
            try {
              await saved
            } catch (error) {
              ended()
              throw error
            }
            void report(rejecting, saved, 'rejected')
          }}
          onClose={() => setRejecting(undefined)}
        />
      )}
    </div>
  )
}
