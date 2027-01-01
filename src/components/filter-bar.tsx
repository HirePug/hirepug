import { useQuery } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import {
  useHydrated,
  useMatch,
  useRouter,
  useRouterState,
} from '@tanstack/react-router'
import { cn } from 'cn'
import { XIcon } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import type { z } from 'zod'
import { takeSecondClick, useClickBeside } from '#/components/click-beside.ts'
import { FormError } from '#/components/form.tsx'
import { PlusIcon } from '#/components/icons.tsx'
import { SearchBox } from '#/components/search-box.tsx'
import { formatDate, viewerTimeZone } from '#/components/time.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import { Input } from '#/components/ui/input.tsx'
import {
  ADDED_BY_TEAM,
  NO_SOURCE,
  applicationOrigins,
  applicationStatuses,
  daySchema,
  interviewFilters,
  isFiltered,
  reviewFilters,
} from '#/lib/application.ts'
import type { ApplicationFilter } from '#/lib/application.ts'
import type { listJobStages } from '#/lib/functions/applications.ts'
import { rejectionReasonsQuery } from '#/lib/functions/rejection-reasons.ts'
import { sourcesQuery } from '#/lib/functions/sources.ts'
import { tagsQuery } from '#/lib/functions/tags.ts'
import { keysOf } from '#/lib/jobs.ts'

const labels = {
  job: 'Job',
  stage: 'Stage',
  status: 'Status',
  tag: 'Tags',
  source: 'Source',
  origin: 'Origin',
  applied: 'Applied date',
  reason: 'Rejection reason',
  review: 'Review',
  interview: 'Interview',
}
type Key = keyof typeof labels
/** All but the days, which are not chosen from a list. */
type ListKey = Exclude<Key, 'applied'>
type Choice = {
  value: string
  name: string
  /** In the chip, after the name of the filter. */
  short?: string
}
type Jobs = Awaited<ReturnType<typeof listJobStages>>
/** Gets the filters as they are by then: a change before it can be loading. */
type Change = (previous: ApplicationFilter) => ApplicationFilter

/** Of the search above a table, to give it the focus. */
export const searchId = 'application-search'
const addId = 'add-filter'
const chipId = (key: Key) => `filter-${key}`
const fromId = 'filter-from'
const toId = 'filter-to'
const wrongOrderId = 'filter-wrong-order'

/** For what goes away with a filter. Unlike the search, it opens no keyboard. */
export const focusAddFilter = () =>
  document.getElementById(addId)?.focus({ preventScroll: true })

/** The zone of the days in a filter, if it has any. */
export const zoneOf = ({ from, to }: Days) =>
  from || to ? viewerTimeZone() : undefined

type Days = Pick<ApplicationFilter, 'from' | 'to'>

/** Whether a loader can ask for the rows. Days are those of the viewer, and the
 * server does not know their zone. */
export const canLoadHere = ({ from, to }: Days) =>
  typeof document !== 'undefined' || !(from || to)

/** The same for a page, which the server has made without those rows. */
export const useCanLoad = ({ from, to }: Days) => useHydrated() || !(from || to)

/** Has the names for the chips there from the start, or a late one would move the
 * list. Never fails. */
export const loadChosen = (
  queryClient: QueryClient,
  { tag, source, reason }: Pick<ApplicationFilter, 'tag' | 'source' | 'reason'>,
) =>
  Promise.allSettled([
    tag.length > 0 && queryClient.ensureQueryData(tagsQuery),
    source.length > 0 && queryClient.ensureQueryData(sourcesQuery),
    reason.length > 0 && queryClient.ensureQueryData(rejectionReasonsQuery),
  ])

/** What the address says, also while the page still loads it. `search` is what
 * the page has. */
export function useAddress<T extends z.ZodType>(
  schema: T,
  search: unknown,
): z.output<T> {
  const page = useMatch({ strict: false, select: ({ pathname }) => pathname })
  const next = useRouterState({
    select: ({ location }) =>
      isSamePage(location.pathname, page) ? location.search : undefined,
  })
  return schema.parse(next ?? search)
}

export const isSamePage = (one: string, other: string) =>
  one.replace(/\/$/, '') === other.replace(/\/$/, '')

const isChosen = (key: Key, filter: ApplicationFilter) =>
  key === 'applied' ? Boolean(filter.from || filter.to) : filter[key].length > 0

const without = (key: Key, filter: ApplicationFilter): ApplicationFilter =>
  key === 'applied' ? { ...filter, from: '', to: '' } : { ...filter, [key]: [] }

const choicesOf = (names: Record<string, string>): Choice[] =>
  Object.entries(names).map(([value, name]) => ({ value, name }))

const archivedName = ({
  name,
  archived,
}: {
  name: string
  archived: boolean
}) => (archived ? `${name} (archived)` : name)

/** For what was deleted, or what the viewer cannot see. */
const unknownNames: Partial<Record<Key, string>> = {
  job: 'Unknown job',
  tag: 'Deleted tag',
  source: 'Deleted source',
  reason: 'Deleted reason',
}

/** What a filter can be. Undefined `choices` are not there yet. */
function useChoices(key: ListKey, filter: ApplicationFilter, jobs: Jobs) {
  // Says soon that there is no connection, and stays so until someone tries again.
  const options = {
    networkMode: 'always',
    retry: 1,
    refetchOnReconnect: false,
  } as const
  const tags = useQuery({ ...tagsQuery, ...options, enabled: key === 'tag' })
  const sources = useQuery({
    ...sourcesQuery,
    ...options,
    enabled: key === 'source',
  })
  const reasons = useQuery({
    ...rejectionReasonsQuery,
    ...options,
    enabled: key === 'reason',
  })
  const chosen: string[] = filter[key]
  const lists: Record<ListKey, () => Choice[] | undefined> = {
    job: () => jobs.map(({ id, title }) => ({ value: id, name: title })),
    stage: () => {
      const names = jobs
        .filter(({ id }) => filter.job.length === 0 || filter.job.includes(id))
        .flatMap(({ stages }) => stages.map(({ name }) => name))
      return [...new Set(names)].map((name) => ({ value: name, name }))
    },
    status: () => choicesOf(applicationStatuses),
    tag: () =>
      tags.data
        ?.filter(
          ({ id, archived, isShown }) =>
            !archived || isShown || chosen.includes(id),
        )
        .map((tag) => ({ value: tag.id, name: archivedName(tag) })),
    source: () =>
      sources.data && [
        ...sources.data.map((source) => ({
          value: source.id,
          name: archivedName(source),
        })),
        { value: NO_SOURCE, name: ADDED_BY_TEAM },
      ],
    origin: () => choicesOf(applicationOrigins),
    reason: () =>
      reasons.data?.map((reason) => ({
        value: reason.id,
        name: archivedName(reason),
      })),
    review: () =>
      // Not in the order of the object, which puts numbers first.
      (['waiting', '1', '2', '3', '4'] as const).map((value) => ({
        value,
        name: reviewFilters[value],
        short: reviewFilters[value].replace(':', ''),
      })),
    interview: () => choicesOf(interviewFilters),
  }
  const known = lists[key]()
  const query = key === 'source' ? sources : key === 'reason' ? reasons : tags
  return {
    choices: known && [
      ...known,
      ...chosen
        .filter((value) => !known.some((choice) => choice.value === value))
        .map((value): Choice => ({ value, name: unknownNames[key] ?? value })),
    ],
    failed: query.isError && !query.isFetching,
    retry: () => void query.refetch(),
  }
}

/** What had the focus when "Loading…" took the place of the page, the filter that
 * was open, and whether it was changed. */
let interrupted: { focus: string; opened?: Key; changed: boolean } | undefined

/** For the browser's Back and Forward. */
function useBack(onBack: () => void) {
  const { history } = useRouter()
  useEffect(() =>
    history.subscribe(({ action: { type } }) => {
      if (type !== 'PUSH' && type !== 'REPLACE') onBack()
    }),
  )
}

/**
 * The search and the filters above a table. `filter` is what the address says.
 */
export function FilterBar({
  filter,
  jobs,
  onChange,
  onReset,
}: {
  filter: ApplicationFilter
  /** To filter by the job, the stage and the status too. */
  jobs?: Jobs
  /** `isSameStep`: this and the change before it are one step for Back. */
  onChange: (change: Change, isSameStep: boolean) => void
  onReset: () => void
}) {
  const router = useRouter()
  const page = useMatch({ strict: false, select: ({ pathname }) => pathname })
  const bar = useRef<HTMLDivElement>(null)
  const [opened, setOpened] = useState<Key>()
  const openedNow = useRef(opened)
  openedNow.current = opened
  // Whether the open filter was changed since it opened.
  const changed = useRef(false)
  // What had the focus before "Loading…", for choices that are not there yet.
  const [focusId, setFocusId] = useState<string>()
  // The next change is a step of its own, also when the choices are still open.
  useBack(() => (changed.current = false))

  const open = (key: Key) => {
    changed.current = false
    setFocusId(undefined)
    setOpened(key)
  }
  const close = (key: Key) => {
    setOpened(undefined)
    // Its chip goes away.
    if (!isChosen(key, filter)) focusAddFilter()
  }
  const change = (next: Change) => {
    onChange(next, changed.current)
    changed.current = true
  }

  useLayoutEffect(() => {
    const before = interrupted
    interrupted = undefined
    // Someone can have gone on to another control.
    if (before && document.activeElement === document.body) {
      setOpened(before.opened)
      setFocusId(before.focus)
      changed.current = before.changed
      document.getElementById(before.focus)?.focus({ preventScroll: true })
    }
    return () => {
      const focus = document.activeElement
      if (
        isSamePage(router.latestLocation.pathname, page) &&
        (openedNow.current || bar.current?.contains(focus))
      )
        interrupted = {
          focus: focus?.id ?? '',
          opened: openedNow.current,
          changed: changed.current,
        }
      // Whoever goes on meanwhile does not get it when they come back.
      const stop = router.subscribe('onBeforeNavigate', () => {
        interrupted = undefined
        stop()
      })
    }
  }, [router, page])

  const keys = keysOf(labels).filter(
    (key) => jobs || !(key === 'job' || key === 'stage' || key === 'status'),
  )
  const shown = keys.filter((key) => key === opened || isChosen(key, filter))
  const others = keys.filter((key) => !shown.includes(key))
  return (
    <div
      ref={bar}
      role="group"
      aria-label="Filters"
      className="flex flex-wrap items-center gap-3"
    >
      <SearchBox
        id={searchId}
        label="Search by name or email"
        value={filter.q}
        onSearch={(q) => onChange((previous) => ({ ...previous, q }), true)}
      />
      {/* Together, so that the room for "Reset" is never an empty line. */}
      <div className="flex items-center gap-1">
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button id={addId} variant="outline" className="pl-4">
              <PlusIcon />
              Add filter
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" aria-labelledby={addId}>
            {others.map((key) => (
              <DropdownMenuItem
                key={key}
                onSelect={() => {
                  // Its double click could land on a choice.
                  takeSecondClick()
                  open(key)
                }}
              >
                {labels[key]}
              </DropdownMenuItem>
            ))}
            {others.length === 0 && (
              <DropdownMenuLabel>All filters are in use.</DropdownMenuLabel>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <ResetButton
          onReset={
            isFiltered(filter)
              ? () => {
                  onReset()
                  focusAddFilter()
                }
              : undefined
          }
        />
      </div>
      {/* On a phone, each on a line of its own, or a new one would be cut. */}
      {shown.length > 0 && (
        <div className="flex w-full min-w-0 flex-col items-start gap-3 sm:contents">
          {shown.map((key) => {
            const chip = {
              open: key === opened,
              onOpenChange: (next: boolean) => (next ? open(key) : close(key)),
              onChange: change,
              onRemove: () => {
                onChange((previous) => without(key, previous), false)
                focusAddFilter()
              },
              filter,
            }
            return key === 'applied' ? (
              <DaysChip key={key} focusId={focusId} {...chip} />
            ) : (
              <ListChip key={key} name={key} jobs={jobs ?? []} {...chip} />
            )
          })}
        </div>
      )}
    </div>
  )
}

/** Removes all filters. Always keeps its room. */
export function ResetButton({
  onReset,
}: {
  /** Undefined: there is no filter. */
  onReset?: (click: MouseEvent) => void
}) {
  const hydrated = useHydrated()
  return (
    <Button
      variant="link"
      className={cn('px-2', !onReset && 'invisible')}
      disabled={!hydrated}
      onClick={onReset}
    >
      Reset
    </Button>
  )
}

type ChipProps = {
  filter: ApplicationFilter
  open: boolean
  onOpenChange: (open: boolean) => void
  onChange: (change: Change) => void
  onRemove: () => void
}

/** The pill around the button of a filter. */
function Chip({
  name,
  open,
  onRemove,
  children,
}: Pick<ChipProps, 'open' | 'onRemove'> & { name: Key; children: ReactNode }) {
  const hydrated = useHydrated()
  const pill = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState<number>()
  // What is chosen makes it wider. It stays on its line until it is closed, or
  // the choices would go somewhere else under the pointer.
  useLayoutEffect(() => {
    const line = pill.current?.closest('[role=group]')
    if (!open || !line || !pill.current) return
    // On a phone, a new chip can be below what is in sight, and its choices too.
    pill.current.scrollIntoView({ block: 'nearest' })
    setRoom(
      line.getBoundingClientRect().right -
        pill.current.getBoundingClientRect().left,
    )
    return () => setRoom(undefined)
  }, [open])
  return (
    <div
      ref={pill}
      style={{ maxWidth: room && `min(${room}px, 24rem)` }}
      className="flex h-12 max-w-[min(24rem,100%)] min-w-0 items-center rounded-full border border-input bg-tint-strong"
    >
      {children}
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Remove ${labels[name]} filter`}
        disabled={!hydrated}
        onClick={onRemove}
      >
        <XIcon />
      </Button>
    </div>
  )
}

const chipButtonClass =
  'flex h-full min-w-0 items-center gap-1 rounded-full pr-1 pl-4 disabled:opacity-50'

/** A name that is too long is cut, but not how many more there are. Two days with
 * their years take two lines on a phone. */
const ChipText = ({ name, names }: { name: Key; names: string[] }) => (
  <>
    <span
      className={
        name === 'applied' ? 'line-clamp-2 text-left leading-tight' : 'truncate'
      }
    >
      {labels[name]}
      {names.length > 0 &&
        `: ${names.length < 3 ? names.join(', ') : names[0]}`}
    </span>
    {names.length > 2 && <span className="shrink-0"> +{names.length - 1}</span>}
  </>
)

function ListChip({
  name,
  filter,
  jobs,
  open,
  onOpenChange,
  onChange,
  onRemove,
}: ChipProps & { name: ListKey; jobs: Jobs }) {
  const { choices, failed, retry } = useChoices(name, filter, jobs)
  const list = useRef<HTMLDivElement>(null)
  const isThere = choices !== undefined
  // "Try again" goes away, and the focus with it.
  useEffect(() => {
    if (open && document.activeElement === document.body) list.current?.focus()
  }, [open, isThere, failed])
  const chosen: string[] = filter[name]
  const names = choices
    ? choices
        .filter(({ value }) => chosen.includes(value))
        .map((choice) => choice.short ?? choice.name)
    : chosen.length > 0
      ? [`${chosen.length} chosen`]
      : []
  const toggle = (value: string) =>
    onChange((previous) => {
      const before: string[] = previous[name]
      return {
        ...previous,
        [name]: before.includes(value)
          ? before.filter((other) => other !== value)
          : [...before, value],
      }
    })
  return (
    <Chip name={name} open={open} onRemove={onRemove}>
      <DropdownMenu modal={false} open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <button
            id={chipId(name)}
            type="button"
            title={names.join(', ') || undefined}
            className={chipButtonClass}
          >
            <ChipText name={name} names={names} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          ref={list}
          align="start"
          // The button's own id replaces the one the menu would look for.
          aria-labelledby={chipId(name)}
          className="max-w-[min(24rem,var(--radix-dropdown-menu-content-available-width))]"
        >
          {choices ? (
            choices.map((choice) => (
              <DropdownMenuCheckboxItem
                key={choice.value}
                checked={chosen.includes(choice.value)}
                onSelect={(event) => {
                  // The menu stays open for more.
                  event.preventDefault()
                  toggle(choice.value)
                }}
              >
                <span className="min-w-0 wrap-anywhere">{choice.name}</span>
              </DropdownMenuCheckboxItem>
            ))
          ) : failed ? (
            <>
              <DropdownMenuLabel role="alert">
                Could not load.
              </DropdownMenuLabel>
              <DropdownMenuItem
                onSelect={(event) => {
                  event.preventDefault()
                  retry()
                }}
              >
                Try again
              </DropdownMenuItem>
            </>
          ) : (
            <DropdownMenuLabel>Loading…</DropdownMenuLabel>
          )}
          {choices?.length === 0 && (
            <DropdownMenuLabel>
              There is nothing to choose yet.
            </DropdownMenuLabel>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </Chip>
  )
}

/** Before and after the days. Tab stops here after their last part, and goes
 * around. Only the browser knows the parts, so keys cannot tell. */
const DaysEdge = () => (
  <span
    aria-hidden
    tabIndex={0}
    className="sr-only"
    onFocus={({ relatedTarget }) =>
      document
        .getElementById(relatedTarget?.id === fromId ? toId : fromId)
        ?.focus({ preventScroll: true })
    }
  />
)

function DaysChip({
  focusId,
  filter: { from, to },
  open,
  onOpenChange,
  onChange,
  onRemove,
}: ChipProps & { focusId?: string }) {
  const hydrated = useHydrated()
  const trigger = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  useClickBeside({
    open,
    isInside: (target) => box.current?.contains(target) ?? false,
    onClose: () => onOpenChange(false),
  })
  const show = (day: string) => formatDate(new Date(day), 'UTC')
  const days =
    from && to
      ? // The year once, to fit on a phone.
        `${from.slice(0, 4) === to.slice(0, 4) ? show(from).slice(0, -5) : show(from)} – ${show(to)}`
      : from
        ? `from ${show(from)}`
        : to && `until ${show(to)}`
  const isWrongOrder = Boolean(from && to) && from > to
  return (
    <Chip name="applied" open={open} onRemove={onRemove}>
      <Popover.Root open={open} onOpenChange={onOpenChange}>
        <Popover.Trigger asChild>
          <button
            ref={trigger}
            id={chipId('applied')}
            type="button"
            disabled={!hydrated}
            className={chipButtonClass}
          >
            <ChipText name="applied" names={days ? [days] : []} />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            ref={box}
            aria-label={labels.applied}
            align="start"
            sideOffset={4}
            collisionPadding={8}
            className="z-1000000000 grid w-[min(16rem,calc(100vw-1rem))] gap-3 rounded-[14px] border border-input bg-popover p-4 text-popover-foreground shadow-[0_8px_24px_rgb(20_50_90/0.18)]"
            onOpenAutoFocus={(event) => {
              event.preventDefault()
              document
                .getElementById(focusId === toId ? toId : fromId)
                ?.focus({ preventScroll: true })
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              // Someone can be in another field by now.
              if (document.activeElement === document.body)
                trigger.current?.focus({ preventScroll: true })
            }}
          >
            <DaysEdge />
            <DayField
              id={fromId}
              label="From"
              isWrong={isWrongOrder}
              day={from}
              max={to}
              onChange={(day) =>
                onChange((previous) => ({ ...previous, from: day }))
              }
            />
            <DayField
              id={toId}
              label="To"
              isWrong={isWrongOrder}
              day={to}
              min={from}
              onChange={(day) =>
                onChange((previous) => ({ ...previous, to: day }))
              }
            />
            <FormError id={wrongOrderId}>
              {isWrongOrder && '"From" is after "To".'}
            </FormError>
            <DaysEdge />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </Chip>
  )
}

function DayField({
  id,
  label,
  isWrong,
  day,
  min,
  max,
  onChange,
}: {
  id: string
  label: string
  isWrong: boolean
  day: string
  min?: string
  max?: string
  onChange: (day: string) => void
}) {
  const field = useRef<HTMLInputElement>(null)
  // Undefined: what the address says.
  const [typed, setTyped] = useState<string>()
  useBack(() => {
    setTyped(undefined)
    // Half of a day has no value, so React would leave it there.
    if (field.current?.validity.badInput) field.current.value = ''
  })
  return (
    <label className="grid gap-1.5 font-semibold">
      {label}
      <Input
        ref={field}
        id={id}
        type="date"
        aria-invalid={isWrong || undefined}
        aria-describedby={isWrong ? wrongOrderId : undefined}
        className="font-normal"
        min={min || undefined}
        max={max || undefined}
        value={typed ?? day}
        onChange={({ target: { value } }) => {
          setTyped(value)
          // Not the year 2, on the way to 2026.
          if (value === '' || daySchema.safeParse(value).success)
            onChange(value)
        }}
      />
    </label>
  )
}
