import { describe, expect, it } from 'vitest'
import { errorMessage } from './problem-page.tsx'

describe('errorMessage', () => {
  it.each([
    'Failed to fetch',
    'Load failed',
    'NetworkError when attempting to fetch resource.',
  ])('says in plain words that nothing was reached: %s', (message) => {
    expect(errorMessage(new TypeError(message))).toBe(
      'HirePug could not be reached. Check your connection and try again.',
    )
  })

  it('keeps the text of any other error', () => {
    for (const error of [
      new Error('This job does not exist.'),
      new Error('Failed to fetch'),
      new TypeError('x is not a function'),
    ]) {
      expect(errorMessage(error)).toBe(error.message)
    }
  })

  it('has a text for an error without one', () => {
    for (const error of [new Error(), new TypeError(), undefined, 'x']) {
      expect(errorMessage(error)).toBe(
        'Something went wrong. Please try again.',
      )
    }
  })
})
