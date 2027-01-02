import { z } from 'zod'

// Choices, form rules and time zones for interviews, shared by the browser and
// the server.

export const interviewStatuses = {
  scheduled: 'Scheduled',
  completed: 'Completed',
  canceled: 'Canceled',
}

/** What a candidate can answer to an invitation. */
export const rsvpAnswers = ['accepted', 'declined'] as const
export type RsvpAnswer = (typeof rsvpAnswers)[number]
export const candidateRsvps = ['pending', ...rsvpAnswers] as const

export const locationTypes = {
  video: 'Video call',
  phone: 'Phone call',
  address: 'Address',
}
export type LocationType = keyof typeof locationTypes

export function isTimeZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone })
    return true
  } catch {
    return false
  }
}

/** Whether a text is nothing but a web address. */
export const isLink = (text: string) => /^https?:\/\/\S+$/i.test(text)

/** What to show of the link, number or address of an interview. Empty for an
 * address that nobody filled in. */
export const placeOf = (type: LocationType, text: string) =>
  text || (type === 'address' ? '' : locationTypes[type])

/** The same for an email, which has no icon that tells the type. */
export const placeInEmail = (type: LocationType, text: string) =>
  text && type !== 'address' && !(type === 'video' && isLink(text))
    ? `${locationTypes[type]}: ${text}`
    : placeOf(type, text)

export const interviewSchema = z.object({
  date: z.iso.date('Choose a date.'),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a time.'),
  // Not checked against a list: browsers know the same zone by other names.
  timeZone: z.string().max(60).refine(isTimeZone, 'Choose a time zone.'),
  durationMinutes: z.coerce
    .number('Enter the length in minutes.')
    .int('Enter a whole number.')
    .min(5, 'Enter at least 5 minutes.')
    .max(1440, 'Enter at most 1,440 minutes.'),
  locationType: z.enum(
    // Not `keysOf` from lib/jobs.ts, which imports this file.
    Object.keys(locationTypes) as [LocationType, ...LocationType[]],
    'Choose a type.',
  ),
  locationOrLink: z.string().trim().max(500, 'Use at most 500 characters.'),
  instructions: z.string().trim().max(5000, 'Use at most 5,000 characters.'),
  notes: z.string().trim().max(5000, 'Use at most 5,000 characters.'),
})
export type InterviewInput = z.output<typeof interviewSchema>
const interviewVersionSchema = interviewSchema.extend({
  includeCandidate: z.boolean(),
  interviewerIds: z.array(z.uuid()).max(100),
})
/** All that can be changed of an interview. */
export type InterviewVersion = z.output<typeof interviewVersionSchema>

/** How many of its earlier attempts a form sends along with a save. */
export const maxAttempts = 20

/** An interview as its form last showed it, with what the form sent before. */
export const startedFromSchema = interviewVersionSchema.extend({
  id: z.uuid(),
  attempts: z.array(interviewVersionSchema).max(maxAttempts),
})

/** What an event template holds besides its name, and if it invites the
 * candidate. */
export const eventTemplateSchema = z.object({
  durationMinutes: interviewSchema.shape.durationMinutes,
  locationType: interviewSchema.shape.locationType,
  location: interviewSchema.shape.locationOrLink,
  instructions: interviewSchema.shape.instructions,
})
export type EventTemplateDetails = z.output<typeof eventTemplateSchema> & {
  includeCandidate: boolean
}

/** What a company starts with. It can change them in the settings. */
export const defaultEventTemplates: (Pick<
  EventTemplateDetails,
  'durationMinutes' | 'locationType'
> & { name: string })[] = [
  { name: 'Phone screen', durationMinutes: 30, locationType: 'phone' },
  { name: 'Video interview', durationMinutes: 60, locationType: 'video' },
  { name: 'On-site interview', durationMinutes: 60, locationType: 'address' },
]

/** Why the details of an event template are not saved. */
export const eventTemplateChanged = 'Someone else changed this event template.'

/** Why the candidate stays part of an interview. */
export const candidateInvited =
  'The candidate already has an invitation. To leave them out, cancel this interview and add a new one.'

/** Why a changed interview is not saved: a teammate changed it. */
export const interviewChanged =
  'This interview has changed in the meantime. Check the details. If you save again, this version replaces the newer one.'

/** In its place when the form could not follow that change. */
export const interviewNotLoaded =
  'This interview has changed in the meantime, and the newer version could not be loaded. Nothing was saved. Try again in a moment.'

/** Above a preview that is not the one that was read. */
export const emailChanged = 'The email has changed. Check it and send again.'

/** The date and time that clocks in a time zone show, as form fields use them. */
export function toZonedTime(at: Date, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(at)
      .map(({ type, value }) => [type, value]),
  )
  return {
    date: `${parts.year?.padStart(4, '0')}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  }
}

/** The time of an interview for the candidate, in its own time zone. Only on the
 * server: browsers write dates a little differently. */
export const whenText = (startsAt: Date, timeZone: string) =>
  `${startsAt.toLocaleString('en-GB', {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone,
  })} (${timeZone.replaceAll('_', ' ')})`

/** The moment at which clocks in a time zone show this date and time. */
export function fromZonedTime(date: string, time: string, timeZone: string) {
  const wanted = Date.parse(`${date}T${time}Z`)
  const offset = (at: number) => {
    const shown = toZonedTime(new Date(at), timeZone)
    return Date.parse(`${shown.date}T${shown.time}Z`) - at
  }
  // The first result can be on the wrong side of a clock change.
  return new Date(wanted - offset(wanted - offset(wanted)))
}

const DAY = 86_400_000

/** A day, such as "2026-12-22", this many days later. */
export const addDays = (day: string, count: number) =>
  new Date(Date.parse(day) + count * DAY).toISOString().slice(0, 10)

/** The first day of its week. */
export const mondayOf = (day: string) =>
  addDays(day, -((new Date(day).getUTCDay() + 6) % 7))

/** The least that a block in a week takes, so that it can be seen. */
const MIN_MINUTES = 15
const DAY_MINUTES = 1440

/**
 * Where each item goes in a week: for every day from `monday`, its blocks, in
 * minutes after midnight. Those that overlap each get a lane beside the others.
 * shortcut: counts as if no clock changes during an item, which only moves the end
 * of one that is going on in that hour.
 */
export function layOutWeek<
  T extends { date: string; time: string; durationMinutes: number },
>(monday: string, items: T[]) {
  return Array.from({ length: 7 }, (_, index) => {
    const day = addDays(monday, index)
    const blocks = items
      .map((item) => {
        const start =
          (Date.parse(`${item.date}T${item.time}Z`) - Date.parse(day)) / 60_000
        return { item, start, end: start + item.durationMinutes }
      })
      .filter(({ start, end }) => start < DAY_MINUTES && end > 0)
      .map(({ item, start, end }) => {
        const top = Math.min(Math.max(start, 0), DAY_MINUTES - MIN_MINUTES)
        const bottom = Math.min(Math.max(end, top + MIN_MINUTES), DAY_MINUTES)
        return { item, top, bottom, lane: 0, lanes: 1 }
      })
      .sort((a, b) => a.top - b.top)
    let group: typeof blocks = []
    for (const block of blocks) {
      const beside = group.filter(({ bottom }) => bottom > block.top)
      if (beside.length === 0) group = []
      while (beside.some(({ lane }) => lane === block.lane)) block.lane++
      group.push(block)
      const lanes = Math.max(...group.map(({ lane }) => lane)) + 1
      for (const other of group) other.lanes = lanes
    }
    return { day, blocks }
  })
}
