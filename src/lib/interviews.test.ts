import { describe, expect, it } from 'vitest'
import {
  addDays,
  fromZonedTime,
  interviewSchema,
  layOutWeek,
  mondayOf,
  placeInEmail,
  placeOf,
  startedFromSchema,
  toZonedTime,
} from './interviews.ts'

describe('fromZonedTime', () => {
  it.each([
    ['2026-12-21', '10:00', 'UTC', '2026-12-21T10:00'],
    ['2026-12-21', '10:00', 'Asia/Kolkata', '2026-12-21T04:30'],
    ['2026-07-01', '00:15', 'Europe/Berlin', '2026-06-30T22:15'],
    // Either side of the clock changes.
    ['2027-03-14', '01:30', 'America/New_York', '2027-03-14T06:30'],
    ['2027-03-14', '03:30', 'America/New_York', '2027-03-14T07:30'],
    ['2027-11-07', '00:30', 'America/New_York', '2027-11-07T04:30'],
    ['2027-11-07', '02:30', 'America/New_York', '2027-11-07T07:30'],
    ['2027-03-28', '03:30', 'Europe/Berlin', '2027-03-28T01:30'],
    ['2027-01-01', '09:00', 'Pacific/Kiritimati', '2026-12-31T19:00'],
  ])('%s %s in %s', (date, time, zone, utc) => {
    const at = fromZonedTime(date, time, zone)
    expect(at.toISOString()).toBe(`${utc}:00.000Z`)
    expect(toZonedTime(at, zone)).toEqual({ date, time })
  })
})

it('refuses dates, times and zones that do not exist', () => {
  const result = interviewSchema.safeParse({
    date: '2027-02-30',
    time: '24:00',
    timeZone: 'Mars/Olympus',
    durationMinutes: '',
    locationType: 'letter',
    locationOrLink: '',
    instructions: '',
    notes: '',
  })
  expect(result.error?.issues.map((issue) => issue.path[0])).toEqual([
    'date',
    'time',
    'timeZone',
    'durationMinutes',
    'locationType',
  ])
})

it.each([
  ['video', 'https://meet.example/x', 'https://meet.example/x'],
  ['video', '', 'Video call'],
  ['video', 'Ask Ada', 'Video call: Ask Ada'],
  ['phone', '', 'Phone call'],
  ['phone', '+1 555 0100', 'Phone call: +1 555 0100'],
  ['address', '12 Main Street', '12 Main Street'],
  ['address', '', ''],
] as const)('a %s at "%s" is "%s" in an email', (type, text, inEmail) => {
  expect(placeInEmail(type, text)).toBe(inEmail)
  expect(placeOf(type, text)).toBe(text || inEmail)
})

it('takes at most 20 earlier attempts, and 100 interviewers in each', () => {
  const id = crypto.randomUUID()
  const version = (interviewers = 1) => ({
    date: '2099-01-05',
    time: '14:00',
    timeZone: 'UTC',
    durationMinutes: 30,
    locationType: 'video',
    locationOrLink: '',
    instructions: '',
    notes: '',
    includeCandidate: true,
    interviewerIds: Array(interviewers).fill(id),
  })
  const takes = (attempts: unknown[], interviewers?: number) =>
    startedFromSchema.safeParse({ ...version(interviewers), id, attempts })
      .success
  expect(takes(Array(20).fill(version()))).toBe(true)
  expect(takes(Array(21).fill(version()))).toBe(false)
  expect(takes([version(100)], 100)).toBe(true)
  expect(takes([version(101)])).toBe(false)
  expect(takes([], 101)).toBe(false)
})

it('finds the Monday of a week', () => {
  for (const [day, monday] of [
    ['2027-01-04', '2027-01-04'],
    ['2027-01-03', '2026-12-28'],
    ['2026-12-31', '2026-12-28'],
  ] as const)
    expect(mondayOf(day)).toBe(monday)
  expect(addDays('2026-12-28', 7)).toBe('2027-01-04')
})

describe('layOutWeek', () => {
  /** What is in each day: the place in the list, from and to, and the lane. */
  const lay = (...items: [string, string, number][]) =>
    layOutWeek(
      '2027-01-04',
      items.map(([date, time, durationMinutes], index) => ({
        date,
        time,
        durationMinutes,
        index,
      })),
    ).flatMap(({ day, blocks }) =>
      blocks.map(({ item, top, bottom, lane, lanes }) => [
        day.slice(-2),
        item.index,
        `${top}-${bottom}`,
        `${lane + 1}/${lanes}`,
      ]),
    )

  it('puts what overlaps beside each other, and nothing else', () => {
    expect(
      lay(
        ['2027-01-04', '09:00', 60],
        ['2027-01-04', '09:30', 90],
        // Free again in the first lane.
        ['2027-01-04', '10:00', 30],
        ['2027-01-04', '11:00', 60],
        ['2027-01-05', '09:00', 60],
      ),
    ).toEqual([
      ['04', 0, '540-600', '1/2'],
      ['04', 1, '570-660', '2/2'],
      ['04', 2, '600-630', '1/2'],
      ['04', 3, '660-720', '1/1'],
      ['05', 4, '540-600', '1/1'],
    ])
  })

  it('goes on after midnight, and stays inside the week', () => {
    expect(
      lay(
        ['2027-01-03', '23:00', 120],
        ['2027-01-05', '23:30', 60],
        ['2027-01-10', '23:00', 120],
        ['2027-01-11', '00:00', 60],
        ['2027-01-03', '23:00', 60],
      ),
    ).toEqual([
      ['04', 0, '0-60', '1/1'],
      ['05', 1, '1410-1440', '1/1'],
      ['06', 1, '0-30', '1/1'],
      ['10', 2, '1380-1440', '1/1'],
    ])
  })

  it('keeps a short one large enough to see', () => {
    expect(lay(['2027-01-04', '09:00', 5], ['2027-01-04', '23:58', 5])).toEqual(
      [
        ['04', 0, '540-555', '1/1'],
        ['04', 1, '1425-1440', '1/1'],
        ['05', 1, '0-15', '1/1'],
      ],
    )
  })
})
