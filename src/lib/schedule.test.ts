import { describe, expect, it } from 'vitest'
import {
  describeDay,
  nextDay,
  startOfDay,
  findOverlaps,
  groupByDay,
  startingSoon,
  timeIn,
} from '#/lib/schedule.ts'

const at = (iso: string, minutes: number, candidate: string) => ({
  id: candidate,
  startsAt: new Date(iso),
  durationMinutes: minutes,
  candidate,
})

describe('findOverlaps', () => {
  it('marks both interviews of a pair, the later one to change', () => {
    const overlaps = findOverlaps([
      at('2026-12-22T19:00:00Z', 60, 'Esther'),
      at('2026-12-22T18:30:00Z', 60, 'Aiko'),
      // Starts as Esther's ends: no overlap.
      at('2026-12-22T20:00:00Z', 30, 'Uma'),
    ])
    expect(Object.fromEntries(overlaps)).toEqual({
      Aiko: { with: ['Esther'], later: false },
      Esther: { with: ['Aiko'], later: true },
    })
  })

  it('lists everyone an interview overlaps with', () => {
    const overlaps = findOverlaps([
      at('2026-12-22T09:00:00Z', 120, 'Long'),
      at('2026-12-22T09:30:00Z', 30, 'First'),
      at('2026-12-22T10:00:00Z', 30, 'Second'),
    ])
    expect(overlaps.get('Long')).toEqual({
      with: ['First', 'Second'],
      later: false,
    })
    expect(overlaps.get('Second')).toEqual({ with: ['Long'], later: true })
  })
})

describe('groupByDay', () => {
  it('groups by the day in the viewer’s zone and names the days', () => {
    const now = new Date('2026-12-21T10:00:00Z')
    const days = groupByDay(
      [
        at('2026-12-21T20:00:00Z', 30, 'A'),
        // 23:30 in Kolkata on the 22nd, still "Tomorrow" there.
        at('2026-12-22T18:00:00Z', 30, 'B'),
        at('2026-12-23T12:00:00Z', 30, 'C'),
      ],
      'Asia/Kolkata',
      now,
    )
    expect(
      days.map((day) => [
        day.name,
        day.date,
        day.interviews.map((row) => row.id),
      ]),
    ).toEqual([
      ['Tomorrow', 'Tue 22 Dec', ['A', 'B']],
      ['Wednesday', '23 Dec', ['C']],
    ])
    expect(timeIn(new Date('2026-12-22T08:00:00Z'), 'Asia/Kolkata')).toBe(
      '13:30',
    )
  })

  it('keeps the newest first, with the year of another one', () => {
    const days = groupByDay(
      [
        at('2027-01-02T09:00:00Z', 30, 'D'),
        at('2027-01-01T15:00:00Z', 30, 'C'),
        at('2027-01-01T09:00:00Z', 30, 'B'),
        at('2026-12-31T09:00:00Z', 30, 'A'),
      ],
      'UTC',
      new Date('2027-01-02T12:00:00Z'),
    )
    expect(
      days.map((day) => [
        day.name,
        day.fullDate,
        day.interviews.map((row) => row.id),
      ]),
    ).toEqual([
      ['Today', 'Sat 2 Jan', ['D']],
      ['Friday', '1 Jan', ['C', 'B']],
      ['Thursday', '31 Dec 2026', ['A']],
    ])
    expect(describeDay('2027-01-01', '2026-12-31').fullDate).toBe(
      'Fri 1 Jan 2027',
    )
  })

  it('phrases days for a sentence', () => {
    expect(describeDay('2026-12-21', '2026-12-21')).toMatchObject({
      name: 'Today',
      date: 'Mon 21 Dec',
      phrase: 'today',
      brief: 'today',
    })
    expect(describeDay('2026-12-22', '2026-12-21').brief).toBe('tomorrow')
    expect(describeDay('2026-12-24', '2026-12-21')).toMatchObject({
      phrase: 'on Thursday',
      brief: '24 Dec',
    })
    // It started before midnight and is still going on.
    expect(describeDay('2026-12-20', '2026-12-21').brief).toBe('20 Dec')
    expect(describeDay('2027-01-02', '2026-12-21')).toMatchObject({
      name: 'Saturday',
      date: '2 Jan',
      phrase: 'on 2 Jan',
    })
  })
})

describe('startingSoon', () => {
  const start = new Date('2026-12-21T10:00:00Z')
  const minus = (minutes: number) =>
    new Date(start.getTime() - minutes * 60_000)
  it('counts down from 15 minutes before', () => {
    expect(startingSoon('Sven', start, minus(16))).toBeUndefined()
    expect(startingSoon('Sven', start, minus(5))).toBe(
      'Sven starts in 5 minutes',
    )
    expect(startingSoon('Sven', start, minus(0.5))).toBe(
      'Sven starts in 1 minute',
    )
    expect(startingSoon('Sven', start, start)).toBe('Sven starts now')
    expect(startingSoon('Sven', start, minus(-10))).toBe(
      'Sven started 10 minutes ago',
    )
  })
})

it('a day begins at its first moment, also when clocks change at midnight', () => {
  const start = (day: string, zone: string) =>
    startOfDay(day, zone).toISOString()
  expect(start('2026-12-02', 'Asia/Tokyo')).toBe('2026-12-01T15:00:00.000Z')
  // There is no 00:00 on these days.
  expect(start('2026-09-06', 'America/Santiago')).toBe(
    '2026-09-06T04:00:00.000Z',
  )
  expect(start('2026-03-29', 'Asia/Beirut')).toBe('2026-03-28T22:00:00.000Z')
  // It is 00:00 twice on this one.
  expect(start('2026-11-01', 'America/Havana')).toBe('2026-11-01T04:00:00.000Z')
  expect(nextDay('2026-12-31')).toBe('2027-01-01')
})
