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
