import { createHmac, timingSafeEqual } from 'node:crypto'
import { rsvpAnswers } from '#/lib/interviews.ts'
import type { RsvpAnswer } from '#/lib/interviews.ts'
import { isUuid } from '#/lib/schemas.ts'
import type { EmailAction } from '#/server/email-layout.ts'
import { getEnv } from '#/server/env.ts'

// The secret links with which a candidate answers an invitation without signing
// in. Nothing is stored: the link proves itself.

function tokenFor(answer: RsvpAnswer, interviewId: string) {
  const proof = createHmac('sha256', getEnv().AUTH_SECRET)
    .update(`interview-rsvp:${answer}:${interviewId}`)
    .digest('hex')
  return `${answer}-${interviewId}-${proof}`
}

/** What a link is for. Undefined when it is not one of HirePug's, or changed. */
export function readRsvpToken(
  token: string,
): { answer: RsvpAnswer; interviewId: string } | undefined {
  const answer = rsvpAnswers.find((each) => token.startsWith(`${each}-`))
  if (!answer) return undefined
  const interviewId = token.slice(answer.length + 1).slice(0, 36)
  if (!isUuid(interviewId)) return undefined
  const [given, expected] = [token, tokenFor(answer, interviewId)].map((text) =>
    Buffer.from(text),
  ) as [Buffer, Buffer]
  return given.length === expected.length && timingSafeEqual(given, expected)
    ? { answer, interviewId }
    : undefined
}

// Not on the separate careers hostname, which has careers pages only.
const rsvpUrl = (answer: RsvpAnswer, interviewId: string) =>
  `${getEnv().APP_URL}/rsvp/${tokenFor(answer, interviewId)}`

/** The buttons in an invitation. */
export const rsvpActions = (interviewId: string): EmailAction[] => [
  { label: 'Accept interview', url: rsvpUrl('accepted', interviewId) },
  { label: 'Decline interview', url: rsvpUrl('declined', interviewId) },
]
