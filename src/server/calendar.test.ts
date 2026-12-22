import ICAL from 'ical.js'
import { expect, it } from 'vitest'
import { renderCalendar } from './calendar.ts'

const event = {
  method: 'REQUEST',
  uid: '0f7c',
  sequence: 2,
  startsAt: new Date('2027-01-05T08:30:00Z'),
  durationMinutes: 45,
  summary:
    'Interview: Cook; baker, at “Größe & Söhne” with a very long name 😀😀😀',
  description: 'First line\nSecond \\ line',
  location: 'https://meet.example/a,b;c',
  organizerName: 'Größe "Best" Söhne',
  attendee: { name: 'Léa\r\nATTENDEE:x', email: 'lea@example.com' },
} as const

it('is a valid calendar file with the start in UTC', () => {
  const text = renderCalendar(event)
  const calendar = new ICAL.Component(ICAL.parse(text))
  expect(calendar.getFirstPropertyValue('method')).toBe('REQUEST')
  const parsed = calendar.getFirstSubcomponent('vevent')!
  const { startDate, endDate } = new ICAL.Event(parsed)
  expect(startDate.toString()).toBe('2027-01-05T08:30:00Z')
  expect(endDate.toString()).toBe('2027-01-05T09:15:00Z')
  for (const name of ['summary', 'description', 'location'] as const) {
    expect(parsed.getFirstPropertyValue(name)).toBe(event[name])
  }
  expect(parsed.getFirstPropertyValue('sequence')).toBe(2)
  expect(parsed.getAllProperties('attendee')).toHaveLength(1)
  expect(parsed.getFirstPropertyValue('attendee')).toBe(
    'mailto:lea@example.com',
  )

  for (const line of text.split('\r\n')) {
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75)
    // No line was cut inside a character.
    expect(line).not.toContain('\uFFFD')
  }
})
