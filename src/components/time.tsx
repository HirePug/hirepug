import { useHydrated } from '@tanstack/react-router'
import { NativeSelectField } from '#/components/form.tsx'

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')

/**
 * A date in a fixed zone, because the server does not know the viewer's. The
 * months are written out here, because Bun says "Sep" and Chrome "Sept", and
 * React needs the same text from both.
 */
export const formatDate = (date: Date) =>
  `${date.getUTCDate()} ${formatMonth(date)}`

export const formatMonth = (date: Date) =>
  `${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`

const DAY = 86_400_000

/** "Today", "Yesterday" or "3 days ago", in the same zone as `formatDate`. */
export function formatAgo(date: Date, now = new Date()) {
  const days =
    Math.floor(now.getTime() / DAY) - Math.floor(date.getTime() / DAY)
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

export const viewerTimeZone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone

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
