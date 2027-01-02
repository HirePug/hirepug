import { hashKey, onlineManager, useQueryClient } from '@tanstack/react-query'
import type { Query, QueryKey } from '@tanstack/react-query'
import { isNotFound, useRouter } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps, ReactNode, RefObject } from 'react'
import { toast } from 'sonner'
import type { ExternalToast } from 'sonner'
import { errorMessage, useIsOpen } from '#/components/form.tsx'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '#/components/ui/alert-dialog.tsx'
import { Button } from '#/components/ui/button.tsx'
import { isOverLimit } from '#/lib/email-limit.ts'
import { yourJobsQuery } from '#/lib/functions/home.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { isRefusal } from '#/lib/jobs.ts'
import { isPageOver } from '#/lib/middleware.ts'

/** For a message that stays until it is closed, because someone who misses it
 * would not know what happened. */
export const untilClosed: ExternalToast = {
  duration: Infinity,
  closeButton: true,
  classNames: {
    // Over an open dialog, which turns off the pointer for all of the page.
    toast: 'pointer-events-auto',
    // At the end of the message, and large enough for a finger.
    closeButton:
      'static! order-last -my-3! -mr-3! ml-auto size-11! shrink-0 transform-none! border-0! bg-transparent! hover:bg-tint! [&_svg]:size-4',
  },
}

/** For a button that is off while something is saved. Not disabled, which would
 * lose the focus. */
export const whileBusy =
  'transition aria-disabled:opacity-50 aria-disabled:delay-300'

/** How long a message shows, as in sonner. */
const readingTime = 4000

/** The message that the page could not be updated, while there is one. */
let notUpdated: { takeBack: () => void } | undefined

/** What was loaded before a change, and not again since. Kept after the message has
 * gone, for who comes back to it. */
const old = new Set<Query>()

/** Watches `old`, once there was something in it. */
let isWatching = false

/** Since when the open page was on its way, until the message was there or was
 * closed. */
let openedSince: number | undefined

/** The page itself says that the viewer may no longer see this. */
const isGone = ({ state: { error } }: Query) =>
  isNotFound(error) || isRefusal(errorMessage(error))

/** The sidebar is on every page, and makes none of them out of date. */
const isInSidebar = ({ queryHash }: Query) =>
  queryHash === hashKey(yourJobsQuery.queryKey)

/** Whether a reload failed since then, and no other is on its way. Not one that was
 * cancelled, which has no new error: what cancelled it loads the data again, once
 * there is a connection. */
const hasFailed = ({ state }: Query, since: number) =>
  state.isInvalidated &&
  state.fetchStatus !== 'fetching' &&
  (state.errorUpdatedAt >= since || !onlineManager.isOnline())

/** `remember` is for what was loaded before a change, and `say` says that the page
 * still shows some of it. The message goes once nothing on the screen is from then,
 * and comes back on a page that is, and cannot be loaded again. One about a failure
 * stays, without this part, and so does what nobody had the time to read, for as
 * long as any message. */
export function useNotUpdated() {
  const queryClient = useQueryClient()
  const router = useRouter()
  const isOpen = useIsOpen()

  const say = (
    kind: 'success' | 'error' | 'message' = 'message',
    /** What comes before it. */
    text = '',
  ) => {
    // It is said already.
    if (notUpdated && !text) return
    notUpdated?.takeBack()
    openedSince = undefined
    let since = Date.now()
    // The page loads again when someone comes back to it. They read it only now.
    const restart = () => {
      since = Date.now()
    }
    document.addEventListener('visibilitychange', restart)
    const stop = () => {
      document.removeEventListener('visibilitychange', restart)
      if (notUpdated === current) notUpdated = undefined
    }
    // Always a new one: with the same id, it would go away with the old one.
    const id = toast[kind](
      `${text && `${text.replace(/\.$/, '')}. `}This page could not be updated. Reload it to see the change.`,
      {
        ...untilClosed,
        onDismiss: () => {
          // Closed here, while the page was still loading.
          if (notUpdated === current) openedSince = undefined
          stop()
        },
      },
    )
    const current = {
      takeBack: () => {
        stop()
        const left = since + readingTime - Date.now()
        if (kind === 'error') toast.error(text, { ...untilClosed, id })
        else if (text && left > 0)
          toast[kind](text, { id, duration: left, closeButton: false })
        else toast.dismiss(id)
      },
    }
    notUpdated = current
  }

  const remember = (queries: Query[]) => {
    for (const query of queries) if (!isInSidebar(query)) old.add(query)
    if (isWatching) return
    isWatching = true
    const check = () => {
      // The next page can show something old too.
      if (!isOpen(document.body)) return
      const shown = [...old].filter(
        (query) => query.isActive() && !isGone(query),
      )
      const since = openedSince
      if (shown.length === 0) notUpdated?.takeBack()
      else if (
        since !== undefined &&
        shown.some(
          (query) =>
            query.state.data !== undefined &&
            hasFailed(query, since) &&
            // Nobody is signed in any more, or someone else is.
            !isPageOver(query.state.error),
        )
      )
        say()
    }
    queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === 'removed' ||
        (event.type === 'updated' &&
          event.action.type === 'success' &&
          // Not a change that the browser made itself to what it has.
          !event.action.manual)
      )
        old.delete(event.query)
      // Later, when a page that opens has asked for what it shows.
      setTimeout(check)
    })
    let leftAt = Date.now()
    router.subscribe('onBeforeNavigate', () => {
      leftAt = Date.now()
    })
    router.subscribe('onResolved', ({ pathChanged }) => {
      if (pathChanged) openedSince = leftAt
      setTimeout(check)
    })
  }

  return { remember, say }
}

/** Says what was done, once the affected data was asked for again, and whether the
 * page could not be updated since then. */
export function useOutcome(queryKey: QueryKey) {
  const queryClient = useQueryClient()
  const { remember, say } = useNotUpdated()
  return (
    /** Without it, only an outdated page is reported. */
    text: string | undefined,
    since: number,
    kind: 'success' | 'error' = 'success',
  ) => {
    const queries = queryClient.getQueryCache().findAll({ queryKey })
    // Also what other pages show, such as one that was left before the answer. They
    // load it again when they open, which can fail too.
    remember(queries.filter(({ state }) => state.isInvalidated))
    const isOutdated = queries.some(
      (query) =>
        query.isActive() &&
        hasFailed(query, since) &&
        // The change took away the right to see it: the page itself says that.
        !isGone(query) &&
        !isInSidebar(query),
    )
    if (isOutdated) {
      say(text ? kind : 'message', text)
    } else if (text) {
      toast[kind](text)
    }
  }
}

/** Reloads the affected data after a change, then says what was done, and
 * whether the page could not be updated. */
export function useReport(queryKey: QueryKey) {
  const queryClient = useQueryClient()
  const sayOutcome = useOutcome(queryKey)
  return async (
    /** Called after the reload, so it can change what then starts with the new
     * data, such as a form. Without a text, only an outdated page is reported. */
    message: string | (() => string | undefined),
    kind?: 'success' | 'error',
  ) => {
    const since = Date.now()
    // Reload first, so the message never appears next to outdated data.
    await queryClient.invalidateQueries({ queryKey })
    sayOutcome(typeof message === 'string' ? message : message(), since, kind)
  }
}

/**
 * Runs a change, reloads the affected data and reports the outcome. Returns
 * whether the change worked, once the data has been asked for again.
 */
export function useAction(queryKey: QueryKey) {
  const queryClient = useQueryClient()
  const report = useReport(queryKey)
  return async <T,>(
    change: () => Promise<T>,
    message: string | ((result: T) => string | undefined),
    /** Whether it changed something, but not what was asked for. */
    isFailure?: (result: T) => boolean,
  ) => {
    let result: T
    try {
      result = await change()
    } catch (error) {
      // At once: when nothing can be loaded, trying again takes seconds.
      toast.error(errorMessage(error))
      await queryClient.invalidateQueries({ queryKey })
      return false
    }
    await report(
      () => (typeof message === 'string' ? message : message(result)),
      isFailure?.(result) ? 'error' : 'success',
    )
    return true
  }
}

/**
 * For forms that go away once the role of the viewer has changed: waits for a
 * change, and if it is refused for that reason, shows the message on the page
 * and reloads. Also reloads after a refusal because of the daily limit on emails,
 * before the form says so: the page shows how many are left.
 */
export function useRefusalToast() {
  const queryClient = useQueryClient()
  return <T,>(change: Promise<T>) =>
    change.catch(async (error: unknown) => {
      if (isRefusal(errorMessage(error))) {
        toast.error(errorMessage(error))
        void queryClient.invalidateQueries({ queryKey: jobsKey })
      } else if (isOverLimit(errorMessage(error))) {
        await queryClient.invalidateQueries({ queryKey: jobsKey })
      }
      throw error
    })
}

/** Says that a save failed when its form has gone. `useRefusalToast` has said it
 * already when the viewer may not do it. */
export function sayNotSaved(what: string, message: string) {
  if (!isRefusal(message)) toast.error(`${what} ${message}`)
}

/**
 * A button that asks first. When it goes away after confirming, for example
 * with its row, the focus goes to what is left around it in its `Section`. A
 * box without a role then becomes a group, so that a screen reader says where
 * the focus is.
 */
export function ConfirmButton({
  label,
  ariaLabel,
  title,
  description,
  cancelLabel = 'Cancel',
  children,
  focusWithoutSection,
  busy,
  stays,
  onConfirm,
}: {
  label: string
  ariaLabel: string
  title: string
  description: string
  /** What closes the question, when "Cancel" could mean both answers. */
  cancelLabel?: string
  children?: ReactNode
  /** Gets the focus when the whole section goes away. */
  focusWithoutSection?: RefObject<HTMLElement | null>
  /** It then does nothing, but keeps the focus. */
  busy?: boolean
  /** It is still there after confirming. When it goes away later, only the focus
   * that is on it then goes to what is left. */
  stays?: boolean
  onConfirm: () => void
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  /** What is around the button, up to its section, once confirmed. */
  const around = useRef<HTMLElement[]>(undefined)
  useEffect(
    () => () => {
      // Someone can be somewhere else by now.
      if (!around.current || document.activeElement !== document.body) return
      const left = around.current.find(
        (box) => box.isConnected && box.childElementCount > 0,
      )
      const place =
        left?.closest('table') ?? left ?? focusWithoutSection?.current
      if (!place) return
      if (!place.matches('input, [tabindex]')) place.tabIndex = -1
      if (place.matches(':is(div, section, span):not([role])')) {
        const tab = place
          .closest('[role=tabpanel]')
          ?.getAttribute('aria-labelledby')
        const name = tab
          ? document.getElementById(tab)
          : place.closest('section')?.querySelector('h2')
        place.role = 'group'
        place.ariaLabel = name?.textContent ?? null
      }
      place.focus({ preventScroll: true })
    },
    [focusWithoutSection],
  )

  useLayoutEffect(() => {
    if (!stays) return
    const button = trigger.current
    return () => {
      if (document.activeElement !== button) around.current = undefined
    }
  }, [stays])

  function confirm() {
    // The dialog can still be clicked while it fades out.
    if (!open) return
    const section = trigger.current?.closest('section')
    around.current = []
    let box = section && trigger.current?.parentElement
    while (box) {
      around.current.push(box)
      box = box === section ? null : box.parentElement
    }
    onConfirm()
  }

  return (
    <AlertDialog open={open} onOpenChange={(next) => setOpen(next && !busy)}>
      <AlertDialogTrigger asChild>
        <Button
          ref={trigger}
          variant="ghost"
          size="sm"
          className={`px-3.5 text-muted-foreground ${whileBusy}`}
          aria-label={ariaLabel}
          aria-disabled={busy}
        >
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          // The button was in view when the dialog opened. Radix would scroll to
          // it, away from a note that floats over the page.
          event.preventDefault()
          trigger.current?.focus({ preventScroll: true })
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        <AlertDialogFooter>
          <AlertDialogCancel>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={confirm}>
            {label}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function CopyButton({
  text,
  what = 'link',
  onCopied,
  ...button
}: ComponentProps<typeof Button> & {
  text: string
  what?: string
  /** Not called over plain HTTP, where nobody knows whether it was copied. */
  onCopied?: () => void
}) {
  async function copy() {
    // Browsers only allow copying for us over HTTPS.
    if (!window.isSecureContext) {
      window.prompt(`Copy this ${what}:`, text)
      return
    }
    try {
      await navigator.clipboard.writeText(text)
      toast.success(`Copied the ${what}`)
      onCopied?.()
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }
  return (
    <Button {...button} onClick={copy}>
      Copy {what}
    </Button>
  )
}
