import { senderAddress } from '#/server/drivers/email/from.ts'

// Calendar files (iCalendar, RFC 5545) for invitations and feeds of interviews.

/** What the file of an invitation is called. */
export const CALENDAR_FILE = 'interview.ics'

export type CalendarEvent = {
  method: 'REQUEST' | 'CANCEL'
  /** The same for every version of an event, so calendars update it. */
  uid: string
  /** Higher for every version. */
  sequence: number
  startsAt: Date
  durationMinutes: number
  summary: string
  description: string
  location: string
  organizerName: string
  attendee: { name: string; email: string }
}

const utc = (date: Date) => date.toISOString().replace(/[-:]|\.\d{3}/g, '')

const escapeText = (text: string) =>
  text.replace(/[\\;,]/g, '\\$&').replace(/\r?\n|\r/g, '\\n')

/** Names in parameters are quoted. Quotes and line breaks cannot be escaped. */
const quote = (text: string) => `"${text.replace(/["\p{Cc}]/gu, ' ')}"`

/** Splits lines that are longer than 75 bytes, never inside a character. */
function fold(line: string): string {
  let result = ''
  let length = 0
  for (const char of line) {
    const bytes = Buffer.byteLength(char)
    if (length + bytes > 75) {
      result += '\r\n '
      length = 1
    }
    result += char
    length += bytes
  }
  return result
}

/** The lines between BEGIN and END. */
const calendarFile = (lines: string[]) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//HirePug//HirePug//EN',
    ...lines,
    'END:VCALENDAR',
  ]
    .map((line) => `${fold(line)}\r\n`)
    .join('')

// The same in invitations and feeds, so that calendars know it is one event.
const uidLine = (uid: string) => `UID:${uid}@hirepug`

const timeLines = (startsAt: Date, durationMinutes: number) => [
  `DTSTART:${utc(startsAt)}`,
  `DTEND:${utc(new Date(startsAt.getTime() + durationMinutes * 60_000))}`,
]

export function renderCalendar(event: CalendarEvent): string {
  const { method, attendee } = event
  return calendarFile([
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    uidLine(event.uid),
    `SEQUENCE:${event.sequence}`,
    `DTSTAMP:${utc(new Date())}`,
    ...timeLines(event.startsAt, event.durationMinutes),
    `STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`,
    `SUMMARY:${escapeText(event.summary)}`,
    `DESCRIPTION:${escapeText(event.description)}`,
    `LOCATION:${escapeText(event.location)}`,
    // Not the person who planned it: calendars do not add events that seem to
    // come from their owner, and later versions must have the same organizer.
    `ORGANIZER;CN=${quote(event.organizerName)}:mailto:${senderAddress()}`,
    `ATTENDEE;CN=${quote(attendee.name)};ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE:mailto:${attendee.email}`,
    'END:VEVENT',
  ])
}

export type FeedEvent = Pick<
  CalendarEvent,
  'uid' | 'startsAt' | 'durationMinutes' | 'summary' | 'description'
> & {
  changedAt: Date
  /** Empty: none. */
  location: string
}

/** A character that is not allowed in a calendar file would make calendars
 * refuse all of the feed, and candidates type their names themselves. */
const feedText = (text: string) => escapeText(text.replace(/\p{Cc}/gu, ' '))

/** A calendar that people subscribe to with a link. */
export const renderFeed = (events: FeedEvent[]) =>
  calendarFile([
    'X-WR-CALNAME:HirePug interviews',
    ...events.flatMap((event) => [
      'BEGIN:VEVENT',
      uidLine(event.uid),
      `DTSTAMP:${utc(event.changedAt)}`,
      ...timeLines(event.startsAt, event.durationMinutes),
      `SUMMARY:${feedText(event.summary)}`,
      `DESCRIPTION:${feedText(event.description)}`,
      ...(event.location ? [`LOCATION:${feedText(event.location)}`] : []),
      'END:VEVENT',
    ]),
  ])
