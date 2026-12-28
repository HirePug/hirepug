import { describe, expect, it } from 'vitest'
import { errorMessage, failedText } from './problem-page.tsx'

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

  it.each([
    'Invariant failed',
    'Invariant failed: expected content-type header to be set',
  ])('does not show a text of the framework: %s', (message) => {
    expect(errorMessage(new Error(message))).toBe(
      'Something went wrong. Please try again.',
    )
  })

  it('has a text for an error without one', () => {
    for (const error of [new Error(), new TypeError(), undefined, 'x']) {
      expect(errorMessage(error)).toBe(
        'Something went wrong. Please try again.',
      )
    }
  })
})

describe('failedText', () => {
  it('says nothing of the error, unless nothing was reached', () => {
    expect(failedText(new Error('Failed to get session'))).toBe(
      'Please try again in a moment.',
    )
    expect(failedText(new TypeError('Failed to fetch'))).toBe(
      'HirePug could not be reached. Check your connection and try again.',
    )
  })
})
