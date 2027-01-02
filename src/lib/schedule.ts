// How Home and Events lay out interviews: by day in the viewer's time zone. Home
// also marks the ones that overlap.

import { z } from 'zod'
import { fromZonedTime } from '#/lib/interviews.ts'

/** What the page "Events" can show. Its address has it. */
export const eventViewSchema = z.object({
  when: z.enum(['upcoming', 'past']).default('upcoming').catch('upcoming'),
  who: z.enum(['mine', 'all']).default('mine').catch('mine'),
})
export type EventView = z.infer<typeof eventViewSchema>

/** Where an interview is in that list. */
export const eventPlaceSchema = z.object({ startsAt: z.date(), id: z.uuid() })
export type EventPlace = z.infer<typeof eventPlaceSchema>

const DAY = 86_400_000
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
const WEEKDAYS =
  'Sunday Monday Tuesday Wednesday Thursday Friday Saturday'.split(' ')

type Interview = {
  id: string
  startsAt: Date
  durationMinutes: number
  candidate: string
}

const endOf = (interview: Interview) =>
  interview.startsAt.getTime() + interview.durationMinutes * 60_000

/** The day, such as "2026-12-22", that a moment falls on in a zone. */
export const dayIn = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at)

/** The moment a day begins in a zone. Some clocks go forward at midnight. */
export function startOfDay(day: string, timeZone: string) {
  const at = fromZonedTime(day, '00:00', timeZone)
  return dayIn(at, timeZone) < day ? new Date(at.getTime() + DAY / 24) : at
}

/** The day after this one. */
export const nextDay = (day: string) =>
  new Date(Date.parse(day) + DAY).toISOString().slice(0, 10)

/** The time, such as "13:30", in a zone. */
export const timeIn = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at)

/** How a day is named, from the viewer's today. */
export function describeDay(day: string, today: string) {
  const date = new Date(`${day}T00:00:00Z`)
  const weekday = WEEKDAYS[date.getUTCDay()]!
  const short = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`
  const ahead = Math.round(
    (date.getTime() - Date.parse(`${today}T00:00Z`)) / DAY,
  )
  const name = ahead === 0 ? 'Today' : ahead === 1 ? 'Tomorrow' : weekday
  const near = ahead === 0 || ahead === 1
  const year = day.slice(0, 4)
  return {
    name,
    // "Today" and "Tomorrow" do not say which weekday it is.
    date: ahead <= 1 ? `${weekday.slice(0, 3)} ${short}` : short,
    // For a list that also goes back: "Sat 2 Jan", "24 Dec 2026".
    fullDate: `${near ? `${weekday.slice(0, 3)} ` : ''}${short}${today.startsWith(year) ? '' : ` ${year}`}`,
    // For a sentence: "today", "tomorrow", "on Thursday", "on 2 Jan".
    phrase: near ? name.toLowerCase() : `on ${ahead < 7 ? weekday : short}`,
    // Where there is little room: "today", "tomorrow", "24 Dec".
    brief: near ? name.toLowerCase() : short,
  }
}

/** Interviews that are in the order of their time, in one group per day. */
export function groupByDay<T extends Interview>(
  interviews: T[],
  timeZone: string,
  now: Date,
) {
  const today = dayIn(now, timeZone)
  const days: {
    day: string
    name: string
    date: string
    fullDate: string
    interviews: T[]
  }[] = []
  for (const interview of interviews) {
    const day = dayIn(interview.startsAt, timeZone)
    if (days.at(-1)?.day !== day) {
      days.push({ day, ...describeDay(day, today), interviews: [] })
    }
    days.at(-1)!.interviews.push(interview)
  }
  return days
}

/**
 * For each interview that overlaps others: whom it overlaps with, and whether
 * it is the later one of a pair (that one gets the "Change the time" link).
 */
export function findOverlaps(interviews: Interview[]) {
  const sorted = [...interviews].sort(
    (a, b) => a.startsAt.getTime() - b.startsAt.getTime(),
  )
  const overlaps = new Map<string, { with: string[]; later: boolean }>()
  const mark = (interview: Interview, other: Interview, later: boolean) => {
    const entry = overlaps.get(interview.id) ?? { with: [], later: false }
    if (!entry.with.includes(other.candidate)) entry.with.push(other.candidate)
    entry.later ||= later
    overlaps.set(interview.id, entry)
  }
  sorted.forEach((first, index) => {
    for (const second of sorted.slice(index + 1)) {
      // Sorted by start, so no later one overlaps either.
      if (second.startsAt.getTime() >= endOf(first)) break
      mark(first, second, false)
      mark(second, first, true)
    }
  })
  return overlaps
}

/** Minutes until an interview starts, rounded up. Negative once it started. */
export const minutesUntil = (at: Date, now: Date) =>
  Math.ceil((at.getTime() - now.getTime()) / 60_000)

/** The card's title once the next interview is close, else undefined. */
export function startingSoon(name: string, at: Date, now: Date) {
  const minutes = minutesUntil(at, now)
  if (minutes > 15) return undefined
  const count = (n: number) => `${n} minute${n === 1 ? '' : 's'}`
  if (minutes > 0) return `${name} starts in ${count(minutes)}`
  if (minutes === 0) return `${name} starts now`
  return `${name} started ${count(-minutes)} ago`
}
