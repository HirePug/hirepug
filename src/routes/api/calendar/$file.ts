import { createFileRoute } from '@tanstack/react-router'
import { renderFeed } from '#/server/calendar.ts'
import { listFeedEvents } from '#/server/db/calendar-feed.ts'
import { logError } from '#/server/log-error.ts'

const headers = { 'Cache-Control': 'private, no-store' }

/** Someone's interviews, for their calendar. It does not sign in: the name of the
 * file is the secret. */
export const Route = createFileRoute('/api/calendar/$file')({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const token = /^([\da-f]{32})\.ics$/.exec(params.file)?.[1]
        try {
          const events = token && (await listFeedEvents(token))
          if (!events)
            return new Response('Not found', { status: 404, headers })
          return new Response(renderFeed(events), {
            headers: {
              ...headers,
              'Content-Type': 'text/calendar; charset=utf-8',
            },
          })
        } catch (error) {
          // Never an empty calendar: calendars would then remove everything.
          logError('[calendar] could not list the interviews:', error)
          return new Response('Something went wrong', { status: 500, headers })
        }
      },
    },
  },
})
