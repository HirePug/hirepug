import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
  isPageOver,
  requireMember,
  requireMemberEvenIfReadOnly,
  requireMemberInBackground,
} from '#/lib/middleware.ts'
import { afterSchema } from '#/lib/notifications.ts'
import type { After } from '#/lib/notifications.ts'
import * as db from '#/server/db/notifications.ts'

const notificationsKey = ['notifications']

export const countUnread = createServerFn()
  .middleware([requireMemberInBackground])
  .handler(({ context }) => db.countUnread(context.membership))

/** The number in the menu and in the title of the tab. */
export const unreadQuery = queryOptions({
  queryKey: [...notificationsKey, 'unread'],
  queryFn: async () => {
    try {
      return await countUnread()
    } catch (error) {
      // Any other failure leaves the last number.
      if (isPageOver(error)) return 0
      throw error
    }
  },
  staleTime: 30_000,
  // It asks again soon anyway, and `showAsRead` waits for the answer.
  retry: false,
  refetchInterval: 60_000,
  refetchIntervalInBackground: true,
  refetchOnWindowFocus: 'always',
})

export const listNotifications = createServerFn()
  .middleware([requireMember])
  .validator(z.object({ after: afterSchema.optional() }))
  .handler(({ data, context }) =>
    db.listNotifications(context.membership, data.after),
  )
export type Notification = Awaited<
  ReturnType<typeof listNotifications>
>['items'][number]

export const feedQuery = infiniteQueryOptions({
  queryKey: [...notificationsKey, 'feed'],
  queryFn: ({ pageParam }) => listNotifications({ data: { after: pageParam } }),
  initialPageParam: undefined as After | undefined,
  getNextPageParam: ({ items, hasMore }) => {
    const last = items.at(-1)
    return hasMore && last
      ? { createdAt: last.createdAt, id: last.id }
      : undefined
  },
  // "Show more" says at once that it failed, also without a connection.
  retry: false,
  networkMode: 'always',
  refetchOnReconnect: true,
})

/** Marks everything as read, or what is about one application. */
export const markRead = createServerFn({ method: 'POST' })
  .middleware([requireMemberEvenIfReadOnly])
  .validator(z.object({ applicationId: z.uuid().optional() }))
  .handler(({ data, context }) =>
    db.markRead(context.membership, data.applicationId),
  )

/** Shows what `markRead` marked, in what the browser remembers. */
export async function showAsRead(
  queryClient: QueryClient,
  applicationId?: string,
) {
  queryClient.setQueryData(
    feedQuery.queryKey,
    (feed) =>
      feed && {
        ...feed,
        pages: feed.pages.map((page) => ({
          ...page,
          items: page.items.map((item) =>
            !applicationId || item.applicationId === applicationId
              ? { ...item, isUnread: false }
              : item,
          ),
        })),
      },
  )
  // An answer from before, which is on its way, would bring the old number back.
  await queryClient.cancelQueries({ queryKey: unreadQuery.queryKey })
  if (!applicationId) queryClient.setQueryData(unreadQuery.queryKey, 0)
  await queryClient.invalidateQueries({ queryKey: notificationsKey })
}
