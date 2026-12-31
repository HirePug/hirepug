import { describe, expect, it } from 'vitest'
import { bulkLeftText, bulkSentText } from '#/lib/email-limit.ts'

describe('an email to several people and the daily limit', () => {
  it.each([
    [48, '48 of 50 emails to candidates left today, for your whole company.'],
    [5, '5 of 50 emails to candidates left today, for your whole company.'],
    [
      3,
      '3 of 50 emails to candidates left today, for your whole company. Only the first 3 people in the table get this email. For the others it is marked "Not sent: daily limit".',
    ],
    [
      1,
      '1 of 50 emails to candidates left today, for your whole company. Only the first person in the table gets this email. For the others it is marked "Not sent: daily limit".',
    ],
    [
      0,
      'Your company has used its 50 emails to candidates for today. It can send more after midnight UTC. Nobody gets this email now. It is marked "Not sent: daily limit".',
    ],
  ])('says before what happens with %i left for 5 people', (left, text) => {
    expect(bulkLeftText({ left, limit: 50 }, 5)).toBe(text)
  })

  it.each([
    [1, 0, '1 email queued'],
    [3, 0, '3 emails queued'],
    [3, 2, '3 of 5 emails queued. The others were not sent: daily limit.'],
    [0, 2, 'No email was sent: daily limit.'],
  ])('says after how many of %i and %i went', (queued, notSent, text) => {
    expect(bulkSentText(queued, notSent)).toBe(text)
  })
})
