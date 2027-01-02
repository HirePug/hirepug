import { z } from 'zod'

// Choices, form rules and time zones for interviews, shared by the browser and
// the server.

export const interviewStatuses = {
  scheduled: 'Scheduled',
  completed: 'Completed',
  canceled: 'Canceled',
}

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
  locationOrLink: z.string().trim().max(500, 'Use at most 500 characters.'),
  notes: z.string().trim().max(5000, 'Use at most 5,000 characters.'),
})
export type InterviewInput = z.output<typeof interviewSchema>
/** All that can be changed of an interview. */
export type InterviewVersion = InterviewInput & { interviewerIds: string[] }

/** Why a changed interview is not saved: a teammate changed it. */
export const interviewChanged =
  'This interview has changed in the meantime. Check the details. If you save again, this version replaces the newer one.'

/** In its place when the form could not follow that change. */
export const interviewNotLoaded =
  'This interview has changed in the meantime, and the newer version could not be loaded. Nothing was saved. Try Save again in a moment.'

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
