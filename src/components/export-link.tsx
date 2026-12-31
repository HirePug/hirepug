import { useSuspenseQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import type { ComponentProps } from 'react'
import { toast } from 'sonner'
import type { ExternalToast } from 'sonner'
import { untilClosed } from '#/components/actions.tsx'
import { errorMessage } from '#/components/problem-page.tsx'
import { getViewer, viewerQuery } from '#/lib/functions/session.ts'
import {
  notFromHirePugMessage,
  startedCookie,
} from '#/lib/page-organization.ts'

const notFromHere =
  'Nothing was downloaded. Your browser did not tell HirePug that you started this here. A privacy setting or an extension can cause that. Turn it off for HirePug, then try again.'

type Message = [text: string, options?: ExternalToast]

/** One message at a time: a new one takes the place of the one before. */
let lastMessage: string | number = ''

function say(...[text, options]: Message) {
  toast.dismiss(lastMessage)
  // Always a new one: with the same id, it would go away with the old one.
  lastMessage = toast.error(text, options)
}

/** Why the viewer may not download, if so. */
async function findRefusal(): Promise<Message | undefined> {
  try {
    // This fails if the page was opened for another person or organization.
    const viewer = await getViewer()
    if (!viewer) {
      return ['You are signed out. Reload this page to sign in again.']
    }
    if (!viewer.organization?.canManage) {
      return ['Only owners and admins can do this.']
    }
  } catch (error) {
    const message = errorMessage(error)
    // All that `refuseOtherSites` in start.ts says.
    return message === 'Forbidden' ? [notFromHere, untilClosed] : [message]
  }
}

/** How many downloads have not started yet. Not in a component: they go on when
 * the link goes away, such as with its menu or panel. */
let waiting = 0
const listeners = new Set<() => void>()
function addWaiting(change: 1 | -1) {
  waiting += change
  for (const listener of listeners) listener()
}

const MINUTE = 60_000

async function download(href: string) {
  // Browsers offer `crypto.randomUUID` only over HTTPS.
  const id = Math.random().toString(36).slice(2)
  const cookie = startedCookie(id)
  // Not a fetch: the browser saves large files as they arrive. Not a link with
  // `download`: Safari then does not say where it was clicked, and the page
  // cannot see a refusal.
  const frame = document.createElement('iframe')
  const start = Date.now()
  const ended = new AbortController()
  function end(message?: Message) {
    ended.abort()
    clearInterval(timer)
    frame.onload = null
    if (message) {
      // This also stops a file that would still come. Otherwise the frame stays:
      // the browser may only just be taking the file from it.
      frame.remove()
      say(...message)
    }
    addWaiting(-1)
  }
  const timer = setInterval(() => {
    if (document.cookie.includes(cookie)) {
      document.cookie = `${cookie}; Path=/; Max-Age=0`
      end()
    } else if (Date.now() - start >= MINUTE) {
      end([
        'Nothing was downloaded. Check your connection and try again.',
        untilClosed,
      ])
    }
  }, 100)
  addWaiting(1)
  const refusal = await findRefusal()
  // Given up meanwhile.
  if (ended.signal.aborted) return
  if (refusal) return end(refusal)
  toast.dismiss(lastMessage)
  frame.hidden = true
  frame.src = `${href}&download=${id}`
  // Only an answer that is not a file loads in the frame.
  frame.onload = () => {
    const answer = frame.contentDocument?.body.textContent
    end([
      answer?.includes(notFromHirePugMessage)
        ? notFromHere
        : 'Nothing was downloaded. Reload this page and try again.',
      untilClosed,
    ])
  }
  document.body.append(frame)
}

/** Whether a download has not started yet. Leaving the page would stop it, in
 * Safari and Firefox without a word. */
export const useIsDownloadWaiting = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => waiting > 0,
    () => false,
  )

/** Downloads from /api/export, only while the page's person is signed in and its
 * organization is the current one. */
export function ExportLink({
  path,
  filters,
  onClick,
  ...props
}: Omit<ComponentProps<'a'>, 'href' | 'download'> & {
  path: string
  filters?: URLSearchParams
}) {
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  const search = new URLSearchParams(filters)
  // The server checks it again, also for a click before React is ready.
  if (viewer?.organization) {
    search.set('person', viewer.user.id)
    search.set('organization', viewer.organization.id)
  }
  const href = `/api/export/${path}?${search}`
  return (
    <a
      {...props}
      href={href}
      download
      onClick={(event) => {
        // First: a menu stays open when the click is already prevented.
        onClick?.(event)
        event.preventDefault()
        void download(href)
      }}
    />
  )
}
