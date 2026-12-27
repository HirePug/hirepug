import { describe, expect, it } from 'vitest'
import {
  appliedAgo,
  daysSince,
  sortCards,
  stageColor,
  stageHint,
} from './pipeline.ts'

describe('stageColor', () => {
  it('gives the fixed stages their colour and the steps that of their place', () => {
    expect(stageColor('applied', 0)).toBe('var(--primary)')
    expect(stageColor('offer', 3)).toBe('var(--foreground)')
    expect(stageColor('hired', 7)).toBe('var(--success)')
    expect(
      [1, 2, 3, 4, 5, 6].map((place) => stageColor('in_progress', place)),
    ).toEqual([
      '#5694D6',
      '#C0814B',
      '#8064A2',
      '#2E8794',
      '#B4475F',
      '#5694D6',
    ])
  })
})

describe('stageHint', () => {
  it('knows the usual stages and has a fallback', () => {
    expect(stageHint({ name: 'Applied', kind: 'applied' }, true)).toMatch(/New/)
    expect(stageHint({ name: 'Interview', kind: 'in_progress' }, true)).toMatch(
      /meet/,
    )
    expect(stageHint({ name: 'Test task', kind: 'in_progress' }, true)).toBe(
      'Move people here when they reach this step.',
    )
  })

  it('asks nobody to move people who cannot', () => {
    expect(stageHint({ name: 'Hired', kind: 'hired' }, false)).toBeUndefined()
    expect(stageHint({ name: 'Applied', kind: 'applied' }, false)).toMatch(
      /New/,
    )
  })
})

describe('daysSince', () => {
  it.each([
    // The clocks go forward on 29 March, and back on 25 October.
    ['2026-03-28T22:30:00Z', '2026-03-29T22:30:00Z', 2],
    ['2026-03-28T23:30:00Z', '2026-03-29T21:30:00Z', 0],
    ['2026-03-27T12:00:00Z', '2026-03-31T12:00:00Z', 4],
    ['2026-10-24T22:30:00Z', '2026-10-25T22:30:00Z', 0],
    ['2026-10-24T21:30:00Z', '2026-10-25T23:30:00Z', 2],
    ['2026-10-23T12:00:00Z', '2026-10-27T12:00:00Z', 4],
  ])('counts calendar days in Berlin from %s to %s', (at, now, days) => {
    expect(daysSince(new Date(at), 'Europe/Berlin', new Date(now))).toBe(days)
  })
})

describe('appliedAgo', () => {
  it.each([
    ['applied', 'Applied'],
    ['sourced', 'Added'],
  ] as const)('counts calendar days for someone %s', (origin, verb) => {
    const appliedAt = new Date('2025-12-22T23:03:00Z')
    const ago = (now: string) =>
      appliedAgo({ origin, appliedAt }, 'Asia/Kolkata', new Date(now))
    expect(ago('2025-12-22T23:02:00Z')).toBe(`${verb} today`)
    expect(ago('2025-12-23T01:00:00Z')).toBe(`${verb} today`)
    expect(ago('2025-12-23T19:00:00Z')).toBe(`${verb} yesterday`)
    expect(ago('2025-12-30T01:00:00Z')).toBe(`${verb} 7d ago`)
  })
})

describe('sortCards', () => {
  const card = (name: string, day: number) => ({
    name,
    appliedAt: new Date(Date.UTC(2026, 11, day)),
  })
  const cards = [card('b', 20), card('a', 14), card('c', 20), card('d', 17)]
  it('puts the longest wait first, keeping ties in place', () => {
    expect(sortCards(cards, 'wait').map((c) => c.name)).toEqual([
      'a',
      'd',
      'b',
      'c',
    ])
  })
  it('puts the newest first', () => {
    expect(sortCards(cards, 'newest').map((c) => c.name)).toEqual([
      'b',
      'c',
      'd',
      'a',
    ])
  })
})
