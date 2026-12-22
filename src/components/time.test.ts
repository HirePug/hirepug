import { expect, it } from 'vitest'
import { formatAgo } from '#/components/time.tsx'

it('counts days in UTC', () => {
  const now = new Date('2026-12-21T00:30:00Z')
  expect(formatAgo(new Date('2026-12-21T00:10:00Z'), now)).toBe('Today')
  expect(formatAgo(new Date('2026-12-20T23:50:00Z'), now)).toBe('Yesterday')
  expect(formatAgo(new Date('2026-12-18T12:00:00Z'), now)).toBe('3 days ago')
})
