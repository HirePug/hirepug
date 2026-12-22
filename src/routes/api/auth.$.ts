import { createFileRoute } from '@tanstack/react-router'
import { getAuth } from '#/server/auth.ts'
import { requestIp } from '#/server/client-ip.ts'
import { getEnv } from '#/server/env.ts'

function handle({ request }: { request: Request }) {
  // Better Auth would redirect to an error page instead.
  const { pathname } = new URL(request.url)
  if (pathname === '/api/auth/callback/google' && !getEnv().GOOGLE_CLIENT_ID) {
    return new Response('Not found', { status: 404 })
  }
  // Better Auth limits attempts per address, and ignores lists of them.
  request.headers.set('X-Forwarded-For', requestIp())
  return getAuth().handler(request)
}

export const Route = createFileRoute('/api/auth/$')({
  server: { handlers: { GET: handle, POST: handle } },
})
