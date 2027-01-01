import { cannotSendText, emailDelays } from '#/lib/email-templates.ts'
import type { EmailDelay } from '#/lib/email-templates.ts'

// The daily limit on emails to candidates, on HirePug Cloud only. The server and
// the page say the same about it.

const emails = (n: number) => `${n} ${n === 1 ? 'email' : 'emails'}`

const again = 'It can send more after midnight UTC.'

const usedUp = (limit: number) =>
  `Your company has used its ${emails(limit)} to candidates for today. ${again}`

/** What the composer says. */
export const emailsLeftText = ({
  left,
  limit,
}: {
  left: number
  limit: number
}) =>
  left > 0
    ? `${left} of ${emails(limit)} to candidates left today, for your whole company.`
    : usedUp(limit)

/** The same for an email to several people, with who does not get it. */
export const bulkLeftText = (
  { left, limit }: { left: number; limit: number },
  people: number,
) => {
  const line = emailsLeftText({ left, limit })
  if (left >= people) return line
  if (left === 0)
    return `${line} Nobody gets this email now. It is marked "Not sent: daily limit".`
  const [first, get] = left === 1 ? ['first', 'gets'] : [`first ${left}`, 'get']
  const others = people - left === 1 ? 'other one' : 'others'
  return `${line} Only the ${first} of the ${people} people you selected ${get} this email, in the order of the table. For the ${others} it is marked "Not sent: daily limit".`
}

const othersNotSent = (count: number) =>
  `The ${count === 1 ? 'other one was' : 'others were'} not sent: daily limit.`

/** What happened to an email to several people. */
export const bulkSentText = (queued: number, notSent: number) =>
  notSent === 0
    ? `${emails(queued)} queued`
    : queued === 0
      ? 'No email was sent: daily limit.'
      : `${queued} of ${emails(queued + notSent)} queued. ${othersNotSent(notSent)}`

/** What a move did with the automatic email of the stage. */
export type AutomaticEmails = {
  queued: number
  notSent: number
  delayMinutes: EmailDelay
  /** The name of the person in "From", if they can't send for the job any more.
   * The queued ones will then not go either. */
  cannotSend?: string
}

/** Says that, after what is said about the move. */
export function automaticEmailsText({
  queued,
  notSent,
  delayMinutes,
  cannotSend,
}: AutomaticEmails) {
  const isOne = queued + notSent === 1
  if (queued === 0) return `No ${isOne ? 'email' : 'emails'}: daily limit.`
  const time = emailDelays[delayMinutes]
  const text = cannotSend
    ? `The ${queued === 1 ? 'email' : emails(queued)} will not be sent: ${cannotSendText(cannotSend)}`
    : `${isOne ? 'Email' : emails(queued)} in ${time}.`
  return notSent > 0 ? `${text} ${othersNotSent(notSent)}` : text
}

/** Ends what is said about a move with a full stop, before `automaticEmailsText`. */
export const asSentence = (message: string) => `${message.replace(/\.$/, '')}.`

/** Adds `automaticEmailsText` to what is said about the move. */
export const withAutomaticEmails = (
  message: string,
  automatic: AutomaticEmails | undefined,
) =>
  automatic
    ? `${asSentence(message)} ${automaticEmailsText(automatic)}`
    : message

const firstVersion = 'The first version was already'

/** Why an email does not go that was changed after an earlier press of "Send" had
 * saved it. Pressing again sends it as a new one. */
export const savedBeforeText = (isScheduled: boolean) =>
  `${firstVersion} ${isScheduled ? 'scheduled' : 'sent'}. Your changes were not. To send them as a new email, send it again.`

/** The same for an email to several people. */
export const bulkSavedBeforeText = (queued: number, notSent: number) =>
  `${firstVersion} saved: ${bulkSentText(queued, notSent).replace(/\.$/, '')}. Your changes were not sent. To send them as a new email, press Send again.`

/** Whether an error is one of these. */
export const isSavedBefore = (message: string) =>
  message.startsWith(firstVersion)

const nothingSent = 'Nothing was sent or saved.'

/** Why the server refuses emails. `day` is for emails that go later than today. */
export const overLimitText = (
  needed: number,
  left: number,
  limit: number,
  day?: string,
) =>
  day
    ? `${nothingSent} Your company has used its ${emails(limit)} to candidates for ${day} (UTC). Choose another day.`
    : left > 0
      ? `${nothingSent} This needs ${emails(needed)} to candidates, and your company has ${left} left today. ${again}`
      : `${nothingSent} ${usedUp(limit)}`

/** Whether an error is `overLimitText`. */
export const isOverLimit = (message: string) => message.startsWith(nothingSent)

/** An error of a form where the email can be left out. If it is
 * `overLimitText`, adds what still works. */
export const orWithoutEmail = (
  message: string | undefined,
  instead: 'reject them' | 'save it',
) =>
  message && isOverLimit(message)
    ? `${message} You can still ${instead} without an email.`
    : message
