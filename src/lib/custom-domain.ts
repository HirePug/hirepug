/** How long a verified domain may be without its records. */
export const GRACE_DAYS = 7

export const domainStatuses = ['pending', 'verified', 'failed'] as const

/** What to create besides the CNAME record, which allows no other beside it. */
export const txtRecord = (hostname: string, code: string) => ({
  name: `_hirepug.${hostname}`,
  value: `hirepug-verification=${code}`,
})

// The name of the TXT record is longer, and has to fit in DNS too.
const MAX_LENGTH = 253 - txtRecord('', '').name.length

/** Whether something is a name as in DNS, in small letters, and no IP address. */
export const isHostname = (text: string) =>
  text.length <= MAX_LENGTH &&
  /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(
    text,
  )

/** The hostname in what someone pasted, or what is wrong with it. */
export function readHostname(
  text: string,
  /** Those of HirePug itself. */
  own: string[],
): { hostname: string } | { problem: string } {
  const [host = ''] = text
    .trim()
    .replace(/^https?:\/\//i, '')
    .split(/[/?#]/)
  // Turns letters such as "ü" into what DNS has for them. It would also take a
  // port, a password and a number.
  const url = /^[^\s:@%\\]+$/.test(host) && URL.parse(`https://${host}`)
  const hostname = url ? url.hostname.replace(/\.$/, '') : ''
  if (own.includes(hostname)) {
    return { problem: 'This address belongs to HirePug itself.' }
  }
  if (!isHostname(hostname)) {
    return { problem: 'Enter a hostname, such as jobs.acme.com.' }
  }
  if (hostname.split('.').length === 2) {
    return {
      problem:
        'Use a subdomain, such as jobs.acme.com. A bare domain is not supported.',
    }
  }
  return { hostname }
}
