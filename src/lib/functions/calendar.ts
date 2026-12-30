import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { requireMemberEvenIfReadOnly } from '#/lib/middleware.ts'
import * as feed from '#/server/db/calendar-feed.ts'

/** When the person who asks made their link, for all their organizations. */
export const getCalendarLink = createServerFn()
  .middleware([requireMemberEvenIfReadOnly])
  .handler(({ context }) => feed.findCalendarLink(context.user.id))

export const calendarLinkQuery = queryOptions({
  queryKey: ['calendar-link'],
  queryFn: () => getCalendarLink(),
})

/** Only this answer and the next one have the link itself. */
export const createCalendarLink = createServerFn({ method: 'POST' })
  .middleware([requireMemberEvenIfReadOnly])
  .handler(({ context }) => feed.createCalendarLink(context.user.id))

export const resetCalendarLink = createServerFn({ method: 'POST' })
  .middleware([requireMemberEvenIfReadOnly])
  .handler(({ context }) => feed.resetCalendarLink(context.user.id))
