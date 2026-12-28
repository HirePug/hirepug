import { getRequestHeader, getRequestIP } from '@tanstack/react-start/server'
import { getIP } from 'better-auth/api'
import { getEnv } from '#/server/env.ts'

/** A visitor's address, as far as it can be trusted. */
export function clientIp(
  forwardedFor: string | undefined,
  socketIp: string | undefined,
  proxies: number,
): string {
  // Visitors can put anything in this header, but each of our own reverse
  // proxies adds an entry at the end. The first of those is the visitor.
  const entries = forwardedFor?.split(',').map((entry) => entry.trim()) ?? []
  const added = proxies > 0 ? entries.slice(-proxies)[0] : undefined
  const ip = added || socketIp || ''
  // Treats the many IPv6 addresses of one connection as one.
  return getIP(new Headers({ 'x-forwarded-for': ip }), {}) ?? 'unknown'
}

/** The address behind the current request. */
export const requestIp = () =>
  clientIp(
    getRequestHeader('x-forwarded-for'),
    getRequestIP(),
    getEnv().TRUSTED_PROXIES,
  )

/** A stored address, for people. Of an IPv6 address only the network is stored,
 * the first half, see `clientIp`. */
export function shownIp(ip: string | null) {
  if (!ip) return 'Unknown'
  // The browser's own rules for addresses leave out the zeros.
  return ip.includes(':')
    ? `${new URL(`http://[${ip}]`).hostname.slice(1, -1)}/64`
    : ip
}
