import { queryOptions } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
  isPageOver,
  requireMember,
  requireMemberEvenIfReadOnly,
  requireMemberInBackground,
} from '#/lib/middleware.ts'
import { placeOf, placeSchema, whatToReadSchema } from '#/lib/notifications.ts'
import type { Place, WhatToRead } from '#/lib/notifications.ts'
import * as db from '#/server/db/notifications.ts'

const notificationsKey = ['notifications']
const feedKey = [...notificationsKey, 'feed']

export const countUnread = createServerFn()
  .middleware([requireMemberInBackground])
  .validator(z.object({ newest: placeSchema.nullish() }))
  .handler(({ data, context }) =>
    db.countUnread(context.membership, data.newest),
  )

/** The number in the menu and in the title of the tab, in two parts: up to the
 * newest one in the list, and what waits above it. */
export const unreadQuery = queryOptions({
  queryKey: [...notificationsKey, 'unread'],
  queryFn: async ({ client }) => {
    const newest = client.getQueryData<Feed>(feedKey)?.newest
    try {
      return { ...(await countUnread({ data: { newest } })), newest }
    } catch (error) {
      // Any other failure leaves the last number.
      if (isPageOver(error)) return { older: 0, newer: 0, newest }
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
  .validator(
    z.object({ after: placeSchema.optional(), downTo: placeSchema.optional() }),
  )
  .handler(({ data, context }) =>
    db.listNotifications(context.membership, data),
  )
type Part = Awaited<ReturnType<typeof listNotifications>>
export type Notification = Part['items'][number]

/** What is on the screen. */
type Feed = Part & {
  /** The newest one when the list was loaded, also when that is gone by now. Null
   * when there was none. */
  newest: Place | null
}

// Both only change in the browser.
/** How often something was marked as read. */
let marks = 0
/** How often the page was opened. */
let visits = 0

/** Asks again when something was marked as read or the list got longer in the
 * meantime: the answer can be from before that. */
async function askFor<T>(
  client: QueryClient,
  ask: (feed: Feed | undefined) => Promise<T>,
) {
  for (;;) {
    const before = client.getQueryData<Feed>(feedKey)
    const marksBefore = marks
    const answer = await ask(before)
    const feed = client.getQueryData<Feed>(feedKey)
    if (
      marks === marksBefore &&
      feed?.newest?.id === before?.newest?.id &&
      feed?.items.at(-1)?.id === before?.items.at(-1)?.id
    )
      return { feed, answer }
  }
}

/** The latest ones, down to the last one on the screen. */
async function loadLatest(client: QueryClient) {
  const { feed, answer } = await askFor(client, (shown) => {
    const last = shown?.items.at(-1)
    return listNotifications({ data: { downTo: last && placeOf(last) } })
  })
  const [first] = answer.items
  const latest: Feed = { ...answer, newest: first ? placeOf(first) : null }
  return { feed, latest }
}

export const feedQuery = queryOptions({
  queryKey: feedKey,
  /** Never adds one by itself, see `showNew`. */
  queryFn: async ({ client }): Promise<Feed> => {
    const { feed, latest } = await loadLatest(client)
    if (!feed) return latest
    const shown = new Set(feed.items.map(({ id }) => id))
    const items = latest.items.filter(({ id }) => shown.has(id))
    // Nothing is left of the list, but there are others.
    if (items.length === 0 && shown.size > 0) return latest
    return { ...feed, items, hasMore: shown.size > 0 && latest.hasMore }
  },
  // `showAsRead` waits for the answer.
  retry: false,
  // Together with the number.
  refetchOnWindowFocus: 'always',
})

/** For who opens the page. Without a connection, it shows what it did before. */
export async function openFeed(client: QueryClient) {
  try {
    const { latest } = await loadLatest(client)
    visits++
    client.setQueryData(feedKey, latest)
  } catch (error) {
    if (!client.getQueryData(feedKey)) throw error
  }
}

/** Puts what is new in the list. Returns the ids of what it added. */
export async function showNew(client: QueryClient) {
  const visit = visits
  const { feed, latest } = await loadLatest(client)
  if (visit !== visits) return []
  client.setQueryData(feedKey, latest)
  void client.invalidateQueries({ queryKey: unreadQuery.queryKey })
  const shown = new Set(feed?.items.map(({ id }) => id))
  return latest.items.map(({ id }) => id).filter((id) => !shown.has(id))
}

/** Adds older ones. Returns their ids. */
export async function showMore(client: QueryClient) {
  const visit = visits
  const { feed, answer } = await askFor(client, (shown) => {
    const last = shown?.items.at(-1)
    return listNotifications({ data: { after: last && placeOf(last) } })
  })
  if (visit !== visits || !feed) return []
  client.setQueryData<Feed>(feedKey, {
    ...feed,
    items: [...feed.items, ...answer.items],
    hasMore: answer.hasMore,
  })
  return answer.items.map(({ id }) => id)
}

/** Marks everything up to a place in the list as read, or what is about one
 * application. */
export const markRead = createServerFn({ method: 'POST' })
  .middleware([requireMemberEvenIfReadOnly])
  .validator(whatToReadSchema)
  .handler(({ data, context }) => db.markRead(context.membership, data))

const isUpTo = (upTo: Place, item: Notification) => {
  const { createdAt, id } = placeOf(item)
  return createdAt === upTo.createdAt
    ? id <= upTo.id
    : createdAt < upTo.createdAt
}

/** Shows what `markRead` marked, in what the browser remembers. */
export async function showAsRead(queryClient: QueryClient, which: WhatToRead) {
  marks++
  queryClient.setQueryData(
    feedQuery.queryKey,
    (feed) =>
      feed && {
        ...feed,
        items: feed.items.map((item) =>
          (
            'upTo' in which
              ? isUpTo(which.upTo, item)
              : item.applicationId === which.applicationId
          )
            ? { ...item, isUnread: false }
            : item,
        ),
      },
  )
  // An answer from before, which is on its way, would bring the old number back.
  await queryClient.cancelQueries({ queryKey: unreadQuery.queryKey })
  if ('upTo' in which)
    queryClient.setQueryData(
      unreadQuery.queryKey,
      (unread) =>
        unread && {
          ...unread,
          older: 0,
          // Of another list, some of these can be read now.
          newer: unread.newest?.id === which.upTo.id ? unread.newer : 0,
        },
    )
  await queryClient.invalidateQueries({ queryKey: notificationsKey })
}
