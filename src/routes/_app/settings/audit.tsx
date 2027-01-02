import { useQuery } from '@tanstack/react-query'
import { createFileRoute, useHydrated } from '@tanstack/react-router'
import { useLayoutEffect, useRef, useState } from 'react'
import { nativeSelectClass } from '#/components/form.tsx'
import { Chip } from '#/components/save-bar.tsx'
import {
  RoomForAnyDay,
  TimeZoneNote,
  formatAgo,
  useTimeZone,
} from '#/components/time.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#/components/ui/table.tsx'
import { auditGroupOf, auditGroups, describeAudit } from '#/lib/audit.ts'
import type { AuditGroup } from '#/lib/audit.ts'
import { auditLogQuery } from '#/lib/functions/privacy.ts'

const PAGE = 50
const start = { limit: PAGE }

export const Route = createFileRoute('/_app/settings/audit')({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(auditLogQuery(start)),
  head: () => ({ meta: [{ title: 'Audit log · HirePug' }] }),
  component: AuditLog,
})

const groups = Object.keys(auditGroups) as AuditGroup[]

/** "Today, 17:52" and "21 Dec 2026", in the viewer's time zone. */
function when(at: Date, timeZone: string) {
  const time = at.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  })
  return {
    when: `${formatAgo(at, timeZone)}, ${time}`,
    date: at.toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }),
  }
}

function AuditLog() {
  const [group, setGroup] = useState<AuditGroup>()
  const [actor, setActor] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const hydrated = useHydrated()
  const timeZone = useTimeZone()
  const { data, isPlaceholderData } = useQuery({
    ...auditLogQuery({ group, actor: actor || undefined, limit }),
    // The page for errors, unless there is something to show. Without a
    // connection, the entries that are there stay until it is back.
    throwOnError: (_, query) => query.state.data === undefined,
    networkMode: 'online',
  })
  const body = useRef<HTMLTableSectionElement>(null)
  /** The last entry when "Show older" was pressed, until the older ones come. */
  const lastBefore = useRef<string>(undefined)
  const filters = useRef<HTMLDivElement>(null)
  /** Finds the filter chosen last, until its list comes. */
  const chosen = useRef<'[aria-pressed=true]' | 'select'>(undefined)
  // With the last ones the button goes away, and the focus with it. It goes to
  // the first new entry, or to the filter when the whole list is new, unless
  // someone has gone on to another control.
  useLayoutEffect(() => {
    if (isPlaceholderData) return
    const last = lastBefore.current
    const filter = chosen.current
    lastBefore.current = undefined
    chosen.current = undefined
    // The first page: they chose another type or person meanwhile.
    if (!last || !data || data.more || limit === PAGE) return
    if (document.activeElement !== document.body) return
    const at = data.rows.findIndex(({ id }) => id === last)
    const next = filter
      ? filters.current?.querySelector<HTMLElement>(filter)
      : body.current?.rows[at + 1]
    next?.focus({ preventScroll: true })
  }, [data, isPlaceholderData, limit])
  if (!data) return null
  const filtered = group !== undefined || actor !== ''
  const empty = !filtered && data.rows.length === 0

  const chooseGroup = (next?: AuditGroup) => {
    chosen.current = '[aria-pressed=true]'
    setGroup(next)
    setLimit(PAGE)
  }
  const reset = () => {
    setGroup(undefined)
    setActor('')
    setLimit(PAGE)
  }

  return (
    <div className="flex flex-col gap-5 pt-2">
      <div className="flex flex-col gap-1.5">
        <h2 className="text-xl leading-tight font-bold tracking-[-0.01em]">
          Who did what
        </h2>
        <p className="max-w-[90ch] text-[15px] leading-[1.45] text-muted-foreground">
          Sign-ins, role changes, deletions
          {data.customDomains
            ? ', exports and changes to the careers domain'
            : ' and exports'}
          . Only owners can see this. Candidates aren't named, because this log
          stays after they're deleted.
        </p>
      </div>
      {empty ? (
        <div className="flex flex-wrap items-center gap-x-7 gap-y-5 rounded-2xl bg-cream p-8">
          <img
            src="/pug.svg"
            alt=""
            className="h-[100px] w-[140px] flex-none"
          />
          <div className="flex flex-[1_1_320px] flex-col gap-2">
            <h3 className="text-2xl leading-[1.2] font-bold tracking-[-0.015em]">
              Nothing recorded yet
            </h3>
            <p className="max-w-[56ch] leading-normal">
              The next time someone signs in, changes a role, deletes something
              or exports candidates, it shows up here.
            </p>
          </div>
        </div>
      ) : (
        <>
          <div
            ref={filters}
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3"
          >
            <div
              role="group"
              aria-label="Show"
              className="flex flex-wrap gap-2"
            >
              <Chip on={group === undefined} onClick={() => chooseGroup()}>
                All
              </Chip>
              {groups
                .filter(
                  (name) => data.customDomains || name !== 'Careers domain',
                )
                .map((name) => (
                  <Chip
                    key={name}
                    on={group === name}
                    onClick={() => chooseGroup(name)}
                  >
                    {name}
                  </Chip>
                ))}
            </div>
            <select
              aria-label="Person"
              className={`rounded-full ${nativeSelectClass}`}
              value={actor}
              onChange={(event) => {
                chosen.current = 'select'
                setActor(event.target.value)
                setLimit(PAGE)
              }}
            >
              <option value="">Everyone</option>
              {data.people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </select>
          </div>
          {data.rows.length > 0 ? (
            <>
              <Table
                aria-label="Audit log"
                className="max-lg:min-w-[760px] [&_tbody_tr:last-child]:border-b-0"
              >
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[20%]">When</TableHead>
                    <TableHead className="w-[24%]">Who</TableHead>
                    <TableHead className="w-[40%]">What</TableHead>
                    <TableHead className="w-[16%]">Type</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody ref={body}>
                  {data.rows.map((row) => {
                    const time = hydrated
                      ? when(row.createdAt, timeZone)
                      : undefined
                    return (
                      <TableRow key={row.id} tabIndex={-1}>
                        <TableCell className="py-[11px] pr-3">
                          <time
                            dateTime={row.createdAt.toISOString()}
                            className="flex flex-col gap-px"
                          >
                            <span className="grid *:[grid-area:1/1]">
                              <RoomForAnyDay
                                text={(zone) =>
                                  `${formatAgo(row.createdAt, zone)}, 00:00`
                                }
                              />
                              <span>{time?.when}</span>
                            </span>
                            <span className="min-h-[1lh] text-sm text-muted-foreground">
                              {time?.date}
                            </span>
                          </time>
                        </TableCell>
                        <TableCell className="py-[11px] pr-3 font-semibold wrap-anywhere whitespace-normal">
                          {row.type === 'sign_in_failed'
                            ? 'Unknown person'
                            : (row.actor ?? 'HirePug')}
                        </TableCell>
                        <TableCell
                          className={`py-[11px] pr-3 wrap-anywhere whitespace-normal ${row.type === 'sign_in_failed' ? 'font-semibold text-destructive' : ''}`}
                        >
                          {describeAudit(row.type, row.data)}
                        </TableCell>
                        <TableCell className="py-[11px] pr-3 text-muted-foreground">
                          {auditGroupOf(row.type)}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                {data.more && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      // This list is the chosen one.
                      if (!isPlaceholderData) chosen.current = undefined
                      lastBefore.current = data.rows.at(-1)?.id
                      setLimit(limit + PAGE)
                    }}
                  >
                    Show older
                  </Button>
                )}
                <TimeZoneNote withRoom />
              </div>
            </>
          ) : (
            <div className="flex flex-col items-start gap-2 border-t-[1.5px] border-foreground py-10">
              <h3 className="text-[22px] font-bold">Nothing matches</h3>
              <p className="text-muted-foreground">
                Try another type or another person.
              </p>
              <Button
                variant="secondary"
                size="sm"
                className="mt-3"
                onClick={reset}
              >
                Show everything
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
