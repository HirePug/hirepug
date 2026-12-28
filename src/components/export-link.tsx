import { useSuspenseQuery } from '@tanstack/react-query'
import type { ComponentProps } from 'react'
import { toast } from 'sonner'
import { errorMessage } from '#/components/problem-page.tsx'
import { getViewer, viewerQuery } from '#/lib/functions/session.ts'

/** One message at a time: a new one takes the place of the one before. */
const id = 'export'

async function download(href: string) {
  try {
    // A failed download has no message. This fails with one if the page was
    // opened for another person or organization.
    const viewer = await getViewer()
    if (!viewer) {
      throw new Error('You are signed out. Reload this page to sign in again.')
    }
    if (!viewer.organization?.canManage) {
      throw new Error('Only owners and admins can do this.')
    }
  } catch (error) {
    toast.error(errorMessage(error), { id })
    return
  }
  toast.dismiss(id)
  // Not a fetch: the browser saves large files as they arrive.
  const link = document.createElement('a')
  link.href = href
  link.download = ''
  link.click()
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
