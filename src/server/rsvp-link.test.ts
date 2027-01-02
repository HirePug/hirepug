import { expect, it } from 'vitest'
import { getEnv } from '#/server/env.ts'
import { readRsvpToken, rsvpActions } from '#/server/rsvp-link.ts'

const interviewId = '7d3c1f0a-5b2e-4c1d-9a8b-0123456789ab'

it('leads to the app, and says which interview and answer it is for', () => {
  expect(rsvpActions(interviewId).map(({ label }) => label)).toEqual([
    'Accept interview',
    'Decline interview',
  ])
  expect(
    rsvpActions(interviewId).map(({ url }) => {
      const [start, token] = url.split('/rsvp/')
      expect(start).toBe(getEnv().APP_URL)
      return readRsvpToken(token!)
    }),
  ).toEqual([
    { answer: 'accepted', interviewId },
    { answer: 'declined', interviewId },
  ])
})

it('does not work after any change', () => {
  const [accept, decline] = rsvpActions(interviewId).map(
    ({ url }) => url.split('/rsvp/')[1]!,
  ) as [string, string]
  for (let at = 0; at < accept.length; at++) {
    const other = accept[at] === 'a' ? 'b' : 'a'
    const changed = accept.slice(0, at) + other + accept.slice(at + 1)
    expect(readRsvpToken(changed)).toBeUndefined()
  }
  for (const changed of [
    '',
    accept.toUpperCase(),
    accept.slice(0, -1),
    `${accept}0`,
    `${accept}é`,
    accept.replace('accepted', 'declined'),
    decline.replace('declined', 'accepted'),
    accept.replace('accepted', 'pending'),
  ])
    expect(readRsvpToken(changed)).toBeUndefined()
})
