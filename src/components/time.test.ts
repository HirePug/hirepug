import { expect, it, vi } from 'vitest'
import { formatAgo, formatDate, viewerTimeZone } from '#/components/time.tsx'

it('names the day in the given zone', () => {
  const at = new Date('2025-12-22T23:03:00Z')
  expect(formatDate(at, 'Asia/Kolkata')).toBe('23 Dec 2025')
  expect(formatDate(at, 'UTC')).toBe('22 Dec 2025')
  expect(formatDate(at, 'Pacific/Niue')).toBe('22 Dec 2025')
  const newYear = new Date('2025-12-31T23:03:00Z')
  expect(formatDate(newYear, 'Asia/Kolkata')).toBe('1 Jan 2026')
})

it('counts days in the given zone', () => {
  const ago = (at: string, now: string, timeZone = 'Asia/Kolkata') =>
    formatAgo(new Date(at), timeZone, new Date(now))
  const at = '2025-12-22T23:03:00Z'
  expect(ago(at, '2025-12-23T01:00:00Z')).toBe('Today')
  expect(ago(at, '2025-12-23T01:00:00Z', 'UTC')).toBe('Yesterday')
  expect(ago(at, '2025-12-23T19:00:00Z')).toBe('Yesterday')
  expect(ago(at, '2025-12-25T19:00:00Z')).toBe('3 days ago')
  // Slightly in the future, also past midnight.
  expect(ago('2025-12-23T18:31:00Z', '2025-12-23T18:29:00Z')).toBe('Today')
})

it.each([
  ['Asia/Kolkata', 'Asia/Kolkata'],
  ['Etc/Unknown', 'UTC'],
  [undefined, 'UTC'],
])('reads the browser zone %s as %s', (timeZone, expected) => {
  const options = Intl.DateTimeFormat().resolvedOptions()
  const spy = vi
    .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
    // The types say there is always a zone, but a browser can leave it out.
    .mockReturnValue(Object.assign(options, { timeZone }))
  try {
    expect(viewerTimeZone()).toBe(expected)
  } finally {
    spy.mockRestore()
  }
})
