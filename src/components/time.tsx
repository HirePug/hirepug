import { useHydrated } from '@tanstack/react-router'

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

/** A moment in the viewer's time zone, which only the browser knows. */
export function LocalTime({ at }: { at: Date }) {
  const hydrated = useHydrated()
  return (
    <time dateTime={at.toISOString()}>
      {hydrated &&
        at.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
    </time>
  )
}

export const viewerTimeZone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone

export function TimeZoneNote() {
  const hydrated = useHydrated()
  return (
    <p className="text-sm text-muted-foreground">
      Times are in your time zone
      {hydrated && ` (${viewerTimeZone().replaceAll('_', ' ')})`}.
    </p>
  )
}
