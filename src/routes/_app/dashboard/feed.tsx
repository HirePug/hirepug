import {
  useQuery,
  useQueryClient,
  useSuspenseInfiniteQuery,
} from '@tanstack/react-query'
import { Link, createFileRoute, useHydrated } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import type { MouseEvent, RefObject } from 'react'
import { toast } from 'sonner'
import { CandidateAvatar } from '#/components/candidate-avatar.tsx'
import { personName } from '#/components/feedback.tsx'
import { errorMessage } from '#/components/form.tsx'
import { EmptyState, PageTitle } from '#/components/page.tsx'
import { ignoreDoubleClick } from '#/components/stage-change.tsx'
import { LocalTime } from '#/components/time.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  feedQuery,
  markRead,
  showAsRead,
  unreadQuery,
} from '#/lib/functions/notifications.ts'
import type { Notification } from '#/lib/functions/notifications.ts'

export const Route = createFileRoute('/_app/dashboard/feed')({
  loader: ({ context }) =>
    context.queryClient.ensureInfiniteQueryData({
      ...feedQuery,
      revalidateIfStale: true,
    }),
  head: () => ({ meta: [{ title: 'Notifications · HirePug' }] }),
  component: Feed,
})

function describe(item: Notification) {
  switch (item.type) {
    case 'application':
      return `New application from ${item.candidate}`
    case 'answer':
      return `New answer ${item.isFromCandidate ? 'from' : 'about'} ${item.candidate}`
    case 'mention':
      return `${personName(item.author)} mentioned you in a note about ${item.candidate}`
  }
}

/** The tab of the application where it is. */
const tabs = {
  application: undefined,
  answer: 'emails',
  mention: 'notes',
} as const

/** For a button that asks the server for something. Shows only the last error. */
function useAsking() {
  const [busy, setBusy] = useState(false)
  const failed = useRef<string | number>(undefined)
  const ask = async (what: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    if (failed.current !== undefined) toast.dismiss(failed.current)
    try {
      await what()
    } catch (error) {
      failed.current = toast.error(errorMessage(error))
    }
    setBusy(false)
  }
  return { ask, busy }
}

/** Not disabled while it asks, which would lose the focus. */
const askingClass =
  'transition aria-disabled:opacity-50 aria-disabled:delay-300'

function Feed() {
  const { data, hasNextPage, fetchNextPage } =
    useSuspenseInfiniteQuery(feedQuery)
  const { data: unread = 0 } = useQuery(unreadQuery)
  const { ask, busy } = useAsking()
  const hydrated = useHydrated()
  const settings = useRef<HTMLAnchorElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const moreButton = useRef<HTMLButtonElement>(null)
  const items = data.pages.flatMap((page) => page.items)

  // The first new one gets the focus, unless someone has gone on.
  const asked = useRef<{ shown: number; click: MouseEvent }>(undefined)
  useEffect(() => {
    const from = asked.current
    if (!from || items.length <= from.shown) return
    asked.current = undefined
    const added = [...(list.current?.children ?? [])].slice(from.shown)
    ignoreDoubleClick(from.click, added)
    const { activeElement } = document
    if (activeElement === document.body || activeElement === moreButton.current)
      added[0]?.querySelector('a')?.focus({ preventScroll: true })
  }, [items.length])

  return (
    <>
      <div className="grid gap-2">
        <PageTitle>Notifications</PageTitle>
        {/* As high without the button, so that the list stays where it is. */}
        <div className="flex min-h-11 items-center justify-between gap-2">
          <Link
            ref={settings}
            to="/dashboard/notifications"
            className="flex min-h-11 items-center font-semibold whitespace-nowrap text-link hover:text-primary"
          >
            Email notifications
          </Link>
          {(unread > 0 || items.some((item) => item.isUnread)) && (
            <MarkAll focusAfter={settings} />
          )}
        </div>
      </div>
      {items.length === 0 ? (
        <EmptyState title="No notifications yet">
          New applications, answers from candidates and mentions show up here.
        </EmptyState>
      ) : (
        <div className="grid grid-cols-1 justify-items-start gap-5">
          <ul
            ref={list}
            aria-label="Notifications"
            className="w-full border-y-[1.5px] border-foreground border-b-border"
          >
            {items.map((item) => (
              <li key={item.id} className="border-border not-first:border-t">
                <Item item={item} />
              </li>
            ))}
          </ul>
          {hasNextPage && (
            <Button
              ref={moreButton}
              variant="secondary"
              size="sm"
              disabled={!hydrated}
              aria-disabled={busy}
              className={askingClass}
              onClick={(click) =>
                ask(async () => {
                  asked.current = { shown: items.length, click }
                  try {
                    await fetchNextPage({ throwOnError: true })
                  } catch (error) {
                    asked.current = undefined
                    // Nobody waits for it on another page.
                    if (list.current) throw error
                  }
                })
              }
            >
              Show more
            </Button>
          )}
        </div>
      )}
    </>
  )
}

function Item({ item }: { item: Notification }) {
  const tab = tabs[item.type]
  return (
    <Link
      to="/dashboard/applications/$applicationId"
      params={{ applicationId: item.applicationId }}
      search={{ tab }}
      hash={tab && 'timeline'}
      className="group flex min-h-[68px] items-center gap-3.5 py-2.5 focus-visible:-outline-offset-3"
    >
      <span className="flex w-2.5 shrink-0">
        {item.isUnread && (
          <>
            <span className="size-2.5 rounded-full bg-primary" />
            <span className="sr-only">Unread</span>
          </>
        )}
      </span>
      <CandidateAvatar id={item.candidateId} />
      <span className="flex min-w-0 flex-col gap-px">
        <span className="text-[17px] leading-snug font-semibold wrap-anywhere group-hover:text-primary">
          {describe(item)}
        </span>
        <span className="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
          <span className="min-w-0 wrap-anywhere">{item.job}</span>
          <LocalTime at={item.createdAt} />
        </span>
      </span>
    </Link>
  )
}

function MarkAll({
  focusAfter,
}: {
  /** Gets the focus when nothing is unread any more, and the button goes. */
  focusAfter: RefObject<HTMLElement | null>
}) {
  const queryClient = useQueryClient()
  const hydrated = useHydrated()
  const { ask, busy } = useAsking()
  useEffect(
    () => () => {
      // Someone can be somewhere else by now.
      if (document.activeElement === document.body)
        focusAfter.current?.focus({ preventScroll: true })
    },
    [focusAfter],
  )
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={!hydrated}
      aria-disabled={busy}
      // On a phone there is just enough room beside the link.
      className={`max-sm:px-3 ${askingClass}`}
      onClick={() =>
        ask(async () => {
          await markRead({ data: {} })
          await showAsRead(queryClient)
          toast.success('All marked as read')
        })
      }
    >
      Mark all as read
    </Button>
  )
}
