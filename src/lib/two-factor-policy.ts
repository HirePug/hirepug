// An organization can require two-factor sign-in. Its members without it can open
// it for 7 more days: see `twoFactorDue` in server/db/organizations.ts.

/** A day such as "8 January", or "8 January 2027". */
export const formatDay = (at: Date, timeZone: string, withYear = false) =>
  at.toLocaleDateString('en-GB', {
    timeZone,
    day: 'numeric',
    month: 'long',
    ...(withYear && { year: 'numeric' }),
  })

/** Whether the time to set it up has passed. Null when there is nothing to do. */
export const isOver = (due: Date | null) => due !== null && due <= new Date()

const why = 'requires two-factor sign-in. Reload this page to set it up.'

export const blockedMessage = (organization: string, method: string) =>
  `${organization} ${why}${method === 'POST' ? ' Nothing was changed.' : ''}`

/** Of something that was loaded, not of a change. */
export const isBlockedError = (error: unknown): error is Error =>
  error instanceof Error && error.message.endsWith(why)
