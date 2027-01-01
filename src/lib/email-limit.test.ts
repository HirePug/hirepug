import { describe, expect, it } from 'vitest'
import {
  bulkLeftText,
  bulkSavedBeforeText,
  bulkSentText,
  withAutomaticEmails,
} from '#/lib/email-limit.ts'

describe('an email to several people and the daily limit', () => {
  it.each([
    [
      4,
      '4 of 50 emails to candidates left today, for your whole company. Only the first 4 of the 5 people you selected get this email, in the order of the table. For the other one it is marked "Not sent: daily limit".',
    ],
    [48, '48 of 50 emails to candidates left today, for your whole company.'],
    [5, '5 of 50 emails to candidates left today, for your whole company.'],
    [
      3,
      '3 of 50 emails to candidates left today, for your whole company. Only the first 3 of the 5 people you selected get this email, in the order of the table. For the others it is marked "Not sent: daily limit".',
    ],
    [
      1,
      '1 of 50 emails to candidates left today, for your whole company. Only the first of the 5 people you selected gets this email, in the order of the table. For the others it is marked "Not sent: daily limit".',
    ],
    [
      0,
      'Your company has used its 50 emails to candidates for today. It can send more after midnight UTC. Nobody gets this email now. It is marked "Not sent: daily limit".',
    ],
  ])('says before what happens with %i left for 5 people', (left, text) => {
    expect(bulkLeftText({ left, limit: 50 }, 5)).toBe(text)
  })

  it('says who gets the last one of two', () => {
    expect(bulkLeftText({ left: 1, limit: 50 }, 2)).toBe(
      '1 of 50 emails to candidates left today, for your whole company. Only the first of the 2 people you selected gets this email, in the order of the table. For the other one it is marked "Not sent: daily limit".',
    )
  })

  it.each([
    [1, 0, '1 email queued'],
    [3, 0, '3 emails queued'],
    [1, 1, '1 of 2 emails queued. The other one was not sent: daily limit.'],
    [4, 1, '4 of 5 emails queued. The other one was not sent: daily limit.'],
    [1, 4, '1 of 5 emails queued. The others were not sent: daily limit.'],
    [5, 0, '5 emails queued'],
    [0, 5, 'No email was sent: daily limit.'],
    [3, 2, '3 of 5 emails queued. The others were not sent: daily limit.'],
    [0, 2, 'No email was sent: daily limit.'],
  ])('says after how many of %i and %i went', (queued, notSent, text) => {
    expect(bulkSentText(queued, notSent)).toBe(text)
  })

  it.each([
    [3, 0, '3 emails queued.'],
    [1, 2, '1 of 3 emails queued. The others were not sent: daily limit.'],
    [0, 2, 'No email was sent: daily limit.'],
  ])(
    'repeats that when the text was changed since',
    (queued, notSent, text) => {
      expect(bulkSavedBeforeText(queued, notSent)).toBe(
        `The first version was already saved: ${text} Your changes were not sent. To send them as a new email, press Send again.`,
      )
    },
  )
})

describe('what is said about a move', () => {
  it.each([
    [1, 0, 'Moved. Email in 1 hour.'],
    [0, 1, 'Moved. No email: daily limit.'],
    [3, 0, 'Moved. 3 emails in 1 hour.'],
    [
      2,
      1,
      'Moved. 2 emails in 1 hour. The other one was not sent: daily limit.',
    ],
    [1, 2, 'Moved. 1 email in 1 hour. The others were not sent: daily limit.'],
    [0, 3, 'Moved. No emails: daily limit.'],
  ])('with %i automatic emails, and %i not sent', (queued, notSent, text) => {
    for (const message of ['Moved', 'Moved.'])
      expect(
        withAutomaticEmails(message, { queued, notSent, delayMinutes: 60 }),
      ).toBe(text)
  })

  it.each([
    [1, 0, 'The email will not be sent: WHY'],
    [3, 0, 'The 3 emails will not be sent: WHY'],
    [
      2,
      1,
      'The 2 emails will not be sent: WHY The other one was not sent: daily limit.',
    ],
    [
      1,
      2,
      'The email will not be sent: WHY The others were not sent: daily limit.',
    ],
    [0, 1, 'No email: daily limit.'],
    [0, 3, 'No emails: daily limit.'],
  ])(
    'with %i emails of someone who cannot send, and %i over the limit',
    (queued, notSent, text) => {
      const why = "Grace Hopper can't send emails for this job any more."
      expect(
        withAutomaticEmails('Moved', {
          queued,
          notSent,
          delayMinutes: 60,
          cannotSend: 'Grace Hopper',
        }),
      ).toBe(`Moved. ${text.replace('WHY', why)}`)
    },
  )

  it('is as before without an automatic email', () => {
    expect(withAutomaticEmails('Moved', undefined)).toBe('Moved')
  })
})
