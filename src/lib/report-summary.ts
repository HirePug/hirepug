import type { applicationSources } from '#/lib/application.ts'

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

export const percent = (part: number, whole: number) =>
  whole ? Math.round((part / whole) * 100) : 0

const fromSource: Record<keyof typeof applicationSources, string> = {
  careers_page: 'came from your careers page',
  embed: 'came from the widget on your website',
  referral: 'came from referrals',
  manual: 'were added by your team',
}

type Sources = {
  source: keyof typeof applicationSources
  applications: number
}[]

/**
 * The text under the title, such as "12 people applied in the last 30 days.
 * Most came from your careers page. You hired 1. Nobody was rejected."
 * `sources` are sorted, the biggest first.
 */
export function summary(
  numbers: { applications: number; hires: number; rejections: number },
  when: string,
  sources: Sources,
) {
  return `${applied(numbers.applications, when, sources)} ${outcome(numbers.hires, numbers.rejections)}`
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

function applied(applications: number, when: string, sources: Sources) {
  const people =
    applications === 0
      ? 'Nobody'
      : applications === 1
        ? '1 person'
        : `${applications.toLocaleString('en-US')} people`
  const first = `${people} applied ${when}.`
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
            : `${percent(top.applications, applications)}%`
  return `${first} ${amount} ${fromSource[top.source]}.`
}
