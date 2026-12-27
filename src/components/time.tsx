import { useHydrated } from '@tanstack/react-router'
import { NativeSelectField } from '#/components/form.tsx'
import { isTimeZone } from '#/lib/interviews.ts'
import { daysSince } from '#/lib/pipeline.ts'
import { dayIn } from '#/lib/schedule.ts'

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

/** A moment in the viewer's time zone, which only the browser knows. */
export function LocalTime({ at }: { at: Date }) {
  const hydrated = useHydrated()
  return <time dateTime={at.toISOString()}>{hydrated && formatLocal(at)}</time>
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
  return (
    <NativeSelectField
      // Starts again when the browser fills in the viewer's zone. A given zone
      // stays, and so does what someone chose before the page was ready.
      key={chosen}
      label="Time zone"
      name={name}
      defaultValue={chosen}
      error={error}
    >
      {/* Browsers leave out UTC, and some names of the same zone. */}
      {[
        ...new Set([
          chosen,
          'UTC',
          ...(hydrated ? Intl.supportedValuesOf('timeZone') : []),
        ]),
      ].map((zone) => (
        <option key={zone} value={zone}>
          {zone.replaceAll('_', ' ')}
        </option>
      ))}
    </NativeSelectField>
  )
}

export function TimeZoneNote() {
  const hydrated = useHydrated()
  return (
    <p className="text-sm text-muted-foreground">
      Times are in your time zone
      {hydrated && ` (${viewerTimeZone().replaceAll('_', ' ')})`}.
    </p>
  )
}
