import type { SystemSource } from '#/lib/application.ts'

// Wording of the reports page that depends on the numbers.

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')

/** "8 Dec", or "8 Dec 2026" with the year. Days are ISO dates in UTC. */
export function shortDay(day: string, withYear = false) {
  const date = new Date(day)
  const text = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`
  return withYear ? `${text} ${date.getUTCFullYear()}` : text
}

/** "22 Nov to 20 Dec 2026", with both years when they differ. */
export function dayRange(from: string, to: string) {
  return `${shortDay(from, from.slice(0, 4) !== to.slice(0, 4))} to ${shortDay(to, true)}`
}

/** A whole percentage, such as "17%", and "< 1%" for a little more than none. */
export function percent(part: number, whole: number) {
  const rounded = whole ? Math.round((part / whole) * 100) : 0
  return part > 0 && whole > 0 && rounded === 0 ? '< 1%' : `${rounded}%`
}

export const roundDays = (days: number) =>
  (Math.round(days * 10) / 10).toLocaleString('en-US')
export const formatDays = (days: number) =>
  `${roundDays(days)} ${roundDays(days) === '1' ? 'day' : 'days'}`

/** In hours when it is less than a day, such as "5 hours". */
export function formatWait(days: number) {
  const hours = Math.round(days * 24)
  if (hours < 1) return '< 1 hour'
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`
  return formatDays(days)
}

const fromSystem: Record<SystemSource, string> = {
  careers_page: 'came from your careers page',
  embed: 'came from the widget on your website',
}

type Source = {
  name: string | null
  system: SystemSource | null
  applications: number
}

const cameFrom = ({ name, system }: Source) =>
  system
    ? fromSystem[system]
    : name === null
      ? 'were added by your team'
      : `came from the source "${name}"`

/**
 * The text under the title, such as "12 applications in the last 30 days.
 * Most came from your careers page. You hired 1. Nobody was rejected."
 * `sources` are sorted, the biggest first.
 */
export function summary(
  numbers: { applications: number; hires: number; rejections: number },
  when: string,
  sources: Source[],
) {
  return `${arrived(numbers.applications, when, sources)} ${outcome(numbers.hires, numbers.rejections)}`
}

function outcome(hires: number, rejections: number) {
  if (!hires && !rejections) return 'Nobody was hired or rejected.'
  const hired = hires
    ? `You hired ${hires.toLocaleString('en-US')}.`
    : 'Nobody was hired.'
  const rejected = rejections
    ? `You rejected ${rejections.toLocaleString('en-US')}.`
    : 'Nobody was rejected.'
  return `${hired} ${rejected}`
}

function arrived(applications: number, when: string, sources: Source[]) {
  const count = applications ? applications.toLocaleString('en-US') : 'No'
  const first = `${count} ${applications === 1 ? 'application' : 'applications'} ${when}.`
  const top = sources[0]
  if (!top || applications < 2) return first
  const share = top.applications / applications
  const amount =
    share === 1
      ? 'All'
      : share >= 0.75
        ? 'Most'
        : share > 0.5
          ? 'More than half'
          : share === 0.5
            ? 'Half'
            : percent(top.applications, applications)
  return `${first} ${amount} ${cameFrom(top)}.`
}
