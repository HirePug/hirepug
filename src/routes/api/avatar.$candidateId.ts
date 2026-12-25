import { createFileRoute } from '@tanstack/react-router'
import { isUuid } from '#/lib/schemas.ts'
import { drawAvatar } from '#/server/avatar.ts'

/** Never looks the candidate up, so it needs no session: every id has a face,
 * and nobody learns from it whether someone exists. */
export const Route = createFileRoute('/api/avatar/$candidateId')({
  server: {
    handlers: {
      GET: ({ params }) =>
        isUuid(params.candidateId)
          ? new Response(drawAvatar(params.candidateId), {
              headers: {
                'Content-Type': 'image/svg+xml',
                // A day, so that a new way of drawing reaches everyone soon.
                'Cache-Control': 'public, max-age=86400',
              },
            })
          : new Response('Not found', { status: 404 }),
    },
  },
})
