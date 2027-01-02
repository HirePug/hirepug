import { useHydrated } from '@tanstack/react-router'
import { useState } from 'react'
import { NativeSelectField } from '#/components/form.tsx'
import { isTimeZone } from '#/lib/interviews.ts'
import { daysSince } from '#/lib/pipeline.ts'
import { dayIn } from '#/lib/schedule.ts'
import { formatDay } from '#/lib/two-factor-policy.ts'

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')

/**
 * The day of a moment in a zone, mostly that of `useTimeZone`. The months are
 * written out here, because Bun says "Sep" and Chrome "Sept", and React needs
 * the same text from both.
 */
export function formatDate(at: Date, timeZone: string) {
  const day = new Date(dayIn(at, timeZone))
  return `${day.getUTCDate()} ${formatMonth(day)}`
}

/** In UTC. */
export const formatMonth = (date: Date) =>
  `${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`

/** "Today", "Yesterday" or "3 days ago", in calendar days of a zone. */
export function formatAgo(at: Date, timeZone: string, now = new Date()) {
  const days = daysSince(at, timeZone, now)
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : `${days} days ago`
}

/** In the viewer's time zone, so only once React is ready. */
export const formatLocal = (at: Date) =>
  at.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })

/**
 * Unseen, as large as a text with a day in it is on any day it can be in the
 * world. In one cell of a grid with that text, nothing moves when the browser
 * fills in the viewer's day.
 */
export function RoomForAnyDay({ text }: { text: (zone: string) => string }) {
  return ['Etc/GMT+12', 'UTC', 'Etc/GMT-14'].map((zone) => (
    <span
      key={zone}
      aria-hidden
      data-text={text(zone)}
      className="invisible before:content-[attr(data-text)]"
    />
  ))
}

/** A moment in the viewer's time zone, which only the browser knows. */
export function LocalTime({
  at,
  after = '',
}: {
  at: Date
  /** The rest of the sentence. Outside, a gap could come before it. */
  after?: string
}) {
  const hydrated = useHydrated()
  return (
    <span className="inline-grid *:[grid-area:1/1]">
      {/* First, as the line of text around it follows the first in the grid.
          Browsers say "Sept", and all digits are as wide. */}
      <RoomForAnyDay
        text={(zone) =>
          `${formatDate(at, zone).replace('Sep', 'Sept')}, 00:00${after}`
        }
      />
      <span>
        <time dateTime={at.toISOString()}>{hydrated && formatLocal(at)}</time>
        {hydrated && after}
      </span>
    </span>
  )
}

/** A day such as "8 January", in the viewer's time zone. */
export function LongDay({
  at,
  withYear,
  after = '',
}: {
  at: Date
  withYear?: boolean
  /** What follows it. Outside, a gap could come before it. */
  after?: string
}) {
  const text = (zone: string) => `${formatDay(at, zone, withYear)}${after}`
  const timeZone = useTimeZone()
  return (
    <span className="inline-grid *:[grid-area:1/1]">
      <RoomForAnyDay text={text} />
      <span>{text(timeZone)}</span>
    </span>
  )
}

/** The browser's time zone, or UTC when it reports none, or one that `Intl`
 * refuses, such as "Etc/Unknown". */
export function viewerTimeZone() {
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions()
  return timeZone && isTimeZone(timeZone) ? timeZone : 'UTC'
}

/** The viewer's time zone. UTC until React is ready, as the server does not
 * know it. */
export const useTimeZone = () => (useHydrated() ? viewerTimeZone() : 'UTC')

/** A menu of time zones. Without a `timeZone` it starts with the viewer's own. */
export function TimeZoneField({
  name,
  timeZone,
  error,
}: {
  name: string
  timeZone?: string
  error?: string
}) {
  const hydrated = useHydrated()
  const chosen = timeZone || (hydrated ? viewerTimeZone() : 'UTC')
  // The order of the choices never changes. Moving or removing the selected one
  // when another zone is given would select something else.
  const [given, setGiven] = useState([chosen])
  if (!given.includes(chosen)) setGiven([...given, chosen])
  return (
    <NativeSelectField
      // Starts again when the browser fills in the viewer's zone. A given zone
      // stays, and so does what someone chose before the page was ready.
      key={timeZone ? undefined : chosen}
      label="Time zone"
      name={name}
      defaultValue={chosen}
      error={error}
    >
      {/* Browsers leave out UTC, and some names of the same zone. */}
      {[
        ...new Set([
          given[0]!,
          'UTC',
          ...(hydrated ? Intl.supportedValuesOf('timeZone') : []),
          ...given,
        ]),
      ].map((zone) => (
        <option key={zone} value={zone}>
          {zone.replaceAll('_', ' ')}
        </option>
      ))}
    </NativeSelectField>
  )
}

export function TimeZoneNote({
  withRoom,
}: {
  /** Keeps room for the longest name, where a long one would not fit on the line
   * or beside something else. */
  withRoom?: boolean
}) {
  const hydrated = useHydrated()
  return (
    // On a phone always two lines, so that nothing below it moves when the
    // browser fills in the zone.
    <p className="grid text-sm text-muted-foreground *:[grid-area:1/1] max-sm:min-h-[2lh]">
      <span>
        Times are in your time zone
        {hydrated ? (
          <>
            {' '}
            <span className="max-sm:block">
              ({viewerTimeZone().replaceAll('_', ' ')}).
            </span>
          </>
        ) : (
          '.'
        )}
      </span>
      {withRoom && (
        <span
          aria-hidden
          data-text="Times are in your time zone (America/North Dakota/New Salem)."
          className="invisible before:content-[attr(data-text)]"
        />
      )}
    </p>
  )
}
