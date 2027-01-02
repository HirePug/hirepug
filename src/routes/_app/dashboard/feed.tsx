import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, useHydrated } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent, RefObject } from 'react'
import { toast } from 'sonner'
import { cn } from 'cn'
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
  openFeed,
  showAsRead,
  showMore,
  showNew,
  unreadQuery,
} from '#/lib/functions/notifications.ts'
import type { Notification } from '#/lib/functions/notifications.ts'
import { shownNumber } from '#/lib/notifications.ts'
import type { Place } from '#/lib/notifications.ts'

export const Route = createFileRoute('/_app/dashboard/feed')({
  // Waits for the latest ones, because nothing is added to the list by itself.
  loader: {
    staleReloadMode: 'blocking',
    handler: ({ context }) => openFeed(context.queryClient),
  },
  // Also for who presses "Notifications" in the menu on this page.
  shouldReload: true,
  // Pointing at that entry adds nothing.
  preload: false,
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
    case 'interview_accepted':
      return `${item.candidate} accepted the interview`
    case 'interview_declined':
      return `${item.candidate} declined the interview`
  }
}

/** The tab of the application where it is. */
const tabs = {
  application: undefined,
  answer: 'emails',
  mention: 'notes',
  interview_accepted: undefined,
  interview_declined: undefined,
} as const

/** The last error of any button here. Not undefined, which would dismiss all
 * messages. */
let failed: string | number = ''

/** For a button that asks the server for something. Shows only the last error of
 * all of them. */
function useAsking() {
  const [busy, setBusy] = useState(false)
  const ask = async (what: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    toast.dismiss(failed)
    try {
      await what()
    } catch (error) {
      // Another button can have failed in the meantime.
      toast.dismiss(failed)
      failed = toast.error(errorMessage(error))
    }
    setBusy(false)
  }
  return { ask, busy }
}

/** Not disabled while it asks, which would lose the focus. */
const askingClass =
  'transition aria-disabled:opacity-50 aria-disabled:delay-300'

function Feed() {
  const { data: feed } = useSuspenseQuery(feedQuery)
  const { data: unread } = useQuery(unreadQuery)
  const settings = useRef<HTMLAnchorElement>(null)
  const [added, setAdded] = useState<Added>()
  const { items, newest } = feed
  // Counted for an earlier list, they are in this one by now.
  const waiting = unread && unread.newest?.id === newest?.id ? unread.newer : 0
  const isAnyUnread =
    items.some((item) => item.isUnread) ||
    (unread && unread.older + unread.newer > waiting)

  // The first one that was added gets the focus, unless someone has gone on.
  // Before `useFocusAfter`.
  useLayoutEffect(() => {
    if (!added) return
    const rows = added.ids.flatMap((id) => document.getElementById(id) ?? [])
    ignoreDoubleClick(added.click, rows)
    const { activeElement } = document
    if (activeElement === document.body || activeElement === added.button)
      rows[0]?.querySelector('a')?.focus({ preventScroll: true })
  }, [added])

  return (
    <>
      <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
        <PageTitle>Notifications</PageTitle>
        {/* As high without the buttons, so that the list stays where it is. */}
        <div className="min-h-11">
          {waiting > 0 && (
            <AddButton
              add={showNew}
              onAdded={setAdded}
              focusAfter={settings}
            >{`Show ${shownNumber(waiting)} new`}</AddButton>
          )}
        </div>
        <div className="flex min-h-11 items-center justify-between gap-2 max-[375px]:min-h-24 max-[375px]:flex-col max-[375px]:items-start max-[375px]:justify-start sm:col-span-2">
          <Link
            ref={settings}
            to="/dashboard/notifications"
            className="flex min-h-11 items-center font-semibold whitespace-nowrap text-link hover:text-primary"
          >
            Notification settings
          </Link>
          {newest && isAnyUnread && (
            <MarkAll upTo={newest} focusAfter={settings} />
          )}
        </div>
      </div>
      {items.length === 0 ? (
        <EmptyState title="No notifications yet">
          New applications, answers from candidates, mentions and accepted or
          declined interviews show up here. You choose which under "Notification
          settings".
        </EmptyState>
      ) : (
        <div className="grid grid-cols-1 justify-items-start gap-5">
          <ul
            aria-label="Notifications"
            className="w-full border-y-[1.5px] border-foreground border-b-border"
          >
            {items.map((item) => (
              <li
                key={item.id}
                id={item.id}
                className="border-border not-first:border-t"
              >
                <Item item={item} />
              </li>
            ))}
          </ul>
          {feed.hasMore && (
            <AddButton add={showMore} onAdded={setAdded} focusAfter={settings}>
              Show more
            </AddButton>
          )}
        </div>
      )}
    </>
  )
}

/** What a button has put in the list. */
type Added = { ids: string[]; click: MouseEvent; button: Element }

function AddButton({
  add,
  onAdded,
  focusAfter,
  children,
}: {
  /** Returns the ids of what it added. */
  add: (queryClient: QueryClient) => Promise<string[]>
  onAdded: (added: Added) => void
  focusAfter: RefObject<HTMLElement | null>
  children: string
}) {
  const queryClient = useQueryClient()
  const hydrated = useHydrated()
  const { ask, busy } = useAsking()
  const ref = useFocusAfter(focusAfter)
  return (
    <Button
      ref={ref}
      variant="secondary"
      size="sm"
      disabled={!hydrated}
      aria-disabled={busy}
      className={askingClass}
      onClick={(click) => {
        const { currentTarget: button } = click
        return ask(async () => {
          try {
            onAdded({ ids: await add(queryClient), click, button })
          } catch (error) {
            // Nobody waits for it on another page.
            if (focusAfter.current) throw error
          }
        })
      }}
    >
      {children}
    </Button>
  )
}

/** For the ref of a button. Gives something else the focus when the button has it
 * and goes away. */
function useFocusAfter(next: RefObject<HTMLElement | null>) {
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const element = button.current
    return () => {
      // React also runs this on a button that stays, while developing. And
      // someone can be somewhere else by now.
      if (!element?.isConnected && document.activeElement === document.body)
        next.current?.focus({ preventScroll: true })
    }
  }, [next])
  return button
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
        <span
          className={cn(
            'text-[17px] leading-snug wrap-anywhere group-hover:text-primary',
            item.isUnread && 'font-semibold',
          )}
        >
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
  upTo,
  focusAfter,
}: {
  upTo: Place
  /** Gets the focus when nothing is unread any more, and the button goes. */
  focusAfter: RefObject<HTMLElement | null>
}) {
  const queryClient = useQueryClient()
  const hydrated = useHydrated()
  const { ask, busy } = useAsking()
  const ref = useFocusAfter(focusAfter)
  return (
    <Button
      ref={ref}
      variant="outline"
      size="sm"
      disabled={!hydrated}
      aria-disabled={busy}
      // On a phone there is just enough room beside the link.
      className={`max-sm:px-2.5 ${askingClass}`}
      onClick={() =>
        ask(async () => {
          await markRead({ data: { upTo } })
          await showAsRead(queryClient, { upTo })
          toast.success('Marked as read')
        })
      }
    >
      Mark all as read
    </Button>
  )
}
