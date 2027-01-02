import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isOutdatedError } from './page-organization.ts'
import { blockedMessage, formatDay, isOver } from './two-factor-policy.ts'

beforeEach(() => vi.useFakeTimers({ now: new Date('2027-01-08T10:00:00Z') }))
afterEach(() => vi.useRealTimers())

it('is over from that moment on, and never where nothing is due', () => {
  expect(isOver(new Date('2027-01-08T10:00:00.001Z'))).toBe(false)
  expect(isOver(new Date('2027-01-08T10:00:00Z'))).toBe(true)
  expect(isOver(null)).toBe(false)
})

it('names the day in a time zone', () => {
  const late = new Date('2027-01-08T23:30:00Z')
  expect(formatDay(late, 'UTC')).toBe('8 January')
  expect(formatDay(late, 'Europe/Berlin', true)).toBe('9 January 2027')
})

it('says that nothing was changed only after a change', () => {
  const load = blockedMessage('Acme', 'GET')
  expect(load).toBe(
    'Acme requires two-factor sign-in. Reload this page to set it up.',
  )
  expect(isOutdatedError(new Error(load))).toBe(true)
  const change = blockedMessage('Acme', 'POST')
  expect(change).toBe(`${load} Nothing was changed.`)
  expect(isOutdatedError(new Error(change))).toBe(false)
})
