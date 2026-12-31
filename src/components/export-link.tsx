import { useSuspenseQuery } from '@tanstack/react-query'
import type { ComponentProps } from 'react'
import { toast } from 'sonner'
import type { ExternalToast } from 'sonner'
import { untilClosed } from '#/components/actions.tsx'
import { errorMessage } from '#/components/problem-page.tsx'
import { getViewer, viewerQuery } from '#/lib/functions/session.ts'
import { notFromHirePugMessage } from '#/lib/page-organization.ts'

const notFromHere =
  'Nothing was downloaded. Your browser did not tell HirePug that you started this here. A privacy setting or an extension can cause that. Turn it off for HirePug, then try again.'

/** One message at a time: a new one takes the place of the one before. */
let lastMessage: string | number = ''

function say(text: string, options?: ExternalToast) {
  toast.dismiss(lastMessage)
  // Always a new one: with the same id, it would go away with the old one.
  lastMessage = toast.error(text, options)
}

async function download(href: string) {
  try {
    // This fails if the page was opened for another person or organization.
    const viewer = await getViewer()
    if (!viewer) {
      throw new Error('You are signed out. Reload this page to sign in again.')
    }
    if (!viewer.organization?.canManage) {
      throw new Error('Only owners and admins can do this.')
    }
  } catch (error) {
    const message = errorMessage(error)
    // All that `refuseOtherSites` in start.ts says.
    if (message === 'Forbidden') say(notFromHere, untilClosed)
    else say(message)
    return
  }
  toast.dismiss(lastMessage)
  // Not a fetch: the browser saves large files as they arrive. Not a link with
  // `download`: Safari then does not say where it was clicked, and the page
  // cannot see a refusal.
  const frame = document.createElement('iframe')
  frame.hidden = true
  frame.src = href
  // Only an answer that is not a file loads in the frame. Otherwise the frame
  // stays: nothing tells when it can go without stopping the download.
  frame.onload = () => {
    const answer = frame.contentDocument?.body.textContent
    frame.remove()
    say(
      answer?.includes(notFromHirePugMessage)
        ? notFromHere
        : 'Nothing was downloaded. Reload this page and try again.',
      untilClosed,
    )
  }
  document.body.append(frame)
}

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
