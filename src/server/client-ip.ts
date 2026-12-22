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
