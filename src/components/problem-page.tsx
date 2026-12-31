import { useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation, useRouter } from '@tanstack/react-router'
import { cn } from 'cn'
import { Button } from '#/components/ui/button.tsx'
import { viewerQuery } from '#/lib/functions/session.ts'

// Kept apart from auth-page.tsx: every page loads these, public ones included,
// and should not load the sign-in client with them.

/** A blue page with the pug, for addresses that lead nowhere. */
export function ProblemPage({
  title,
  className,
  children,
}: {
  title: string
  className?: string
  children?: ReactNode
}) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center bg-sky px-3 py-10 text-foreground">
      <div
        className={cn(
          'grid w-full max-w-[440px] justify-items-center gap-4 rounded-[20px] bg-card p-6 text-center sm:p-10',
          className,
        )}
      >
        <img
          src="/pug.svg"
          alt=""
          className="h-[60px] w-[84px]"
          // Without a connection there is no pug, and no box of a broken image.
          onError={(event) => (event.currentTarget.hidden = true)}
        />
        <h1 className="text-[32px] leading-[1.1] font-bold tracking-[-0.03em] text-balance">
          {title}
        </h1>
        {children}
      </div>
    </main>
  )
}

/** For an address that is no page. With a company, it leads to its open jobs. */
export function NotFoundPage({
  company,
}: {
  company?: { slug: string; name: string }
}) {
  // The widget never reads the session, and on the separate careers hostname
  // the link would lead nowhere.
  const { pathname } = useLocation()
  const { rewrite } = useRouter().options
  const canLink = !rewrite && !pathname.startsWith('/embed/')
  // Not in the loader: the page does not wait for it.
  const { data: viewer } = useQuery({ ...viewerQuery, enabled: canLink })
  const showJobs = canLink && viewer?.organization
  return (
    <ProblemPage
      title="Page not found"
      // The space below is as high as "Go to Jobs" with its gap, which takes
      // its place. So the link to the company's jobs does not move.
      className={company && (showJobs ? 'mt-16' : 'my-16')}
    >
      <p className="leading-normal text-muted-foreground">
        Check the address. The page may have moved or been removed.
      </p>
      {company && (
        <Button
          asChild
          className="mt-2 h-auto min-h-12 max-w-full rounded-3xl py-2 wrap-anywhere whitespace-normal"
        >
          <Link to="/jobs/$orgSlug" params={{ orgSlug: company.slug }}>
            See jobs at {company.name}
          </Link>
        </Button>
      )}
      {showJobs && (
        <Button
          asChild
          variant="outline"
          className={company ? undefined : 'mt-2'}
        >
          {/* Browsers may keep the page that this shows in, see server.ts. */}
          <Link to="/dashboard/jobs" reloadDocument>
            Go to Jobs
          </Link>
        </Button>
      )}
    </ProblemPage>
  )
}

const failedTitle = 'This page could not be loaded'

/** Nothing of the error itself: candidates see this too. */
export const failedText = (error: unknown) =>
  isUnreachable(error) ? errorMessage(error) : 'Please try again in a moment.'

const unreachable =
  'HirePug could not be reached. Check your connection and try again.'

/** Whether HirePug answers at all. Asks for a file that the separate careers
 * hostname has too, and that counts as no view of a job. */
async function isReachable() {
  // Without a connection this fails at once, and a press would seem to do
  // nothing.
  const shown = new Promise((resolve) => setTimeout(resolve, 500))
  try {
    await fetch('/pug.svg', {
      method: 'HEAD',
      cache: 'no-store',
      // Any answer will do, also one that leads to another website.
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    })
    return true
  } catch {
    await shown
    return false
  }
}

/** Why the page failed, and "Try again". That loads the same address again, but
 * only when HirePug can be reached: otherwise the browser's own error page would
 * take the place of this one. A link, so that it also works before the page's
 * scripts have run. */
function useTryAgain(error: unknown) {
  const [checking, setChecking] = useState(false)
  const [misses, setMisses] = useState(0)

  // React does not take over a page that failed, but puts a new one in its place.
  // The focus would go with the old link, which is still there at this point.
  const link = useRef<HTMLAnchorElement>(null)
  const [hadFocus] = useState(
    () =>
      typeof document !== 'undefined' &&
      document.activeElement?.matches('a[href=""]') === true,
  )
  useLayoutEffect(() => {
    if (
      hadFocus &&
      document.activeElement === document.body &&
      // In the widget, the website around it can have the focus.
      (window.parent === window || document.hasFocus())
    ) {
      link.current?.focus({ preventScroll: true })
    }
  }, [hadFocus])

  async function tryAgain(event: MouseEvent<HTMLAnchorElement>) {
    // Opens in a new tab or window.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    if (checking) return
    const pressed = event.currentTarget
    const address = location.href
    setChecking(true)
    const reachable = await isReachable()
    // Also before the page loads: the Stop button or Back can bring this back.
    setChecking(false)
    // Someone who went to another page meanwhile stays there.
    if (!pressed.isConnected || location.href !== address) return
    if (reachable) location.reload()
    else setMisses((count) => count + 1)
  }

  return {
    reason: (
      <span role="alert">
        {/* A new one each time, so that it is read out again. */}
        <span key={misses}>{misses ? unreachable : failedText(error)}</span>
      </span>
    ),
    button: (
      <Button
        asChild
        variant="outline"
        className="aria-disabled:text-muted-foreground"
      >
        <a
          ref={link}
          href=""
          aria-disabled={checking || undefined}
          onClick={tryAgain}
        >
          {checking ? 'Trying again…' : 'Try again'}
        </a>
      </Button>
    ),
  }
}

/** For a page that fails. The server only shows it for a route that names it
 * itself: it does not look at the routes above. Such a route also needs
 * `codeSplitGroupings` without 'errorComponent'. Otherwise this is in a script of
 * its own, which cannot be loaded without a connection. */
export function FailedPage({
  error,
  children,
}: {
  error: unknown
  /** Another way out, below "Try again". */
  children?: ReactNode
}) {
  const { reason, button } = useTryAgain(error)
  return (
    <ProblemPage title={failedTitle}>
      <p className="mb-2 leading-normal text-muted-foreground">{reason}</p>
      {button}
      {children}
    </ProblemPage>
  )
}

const focus = (element: HTMLElement | null) => element?.focus()

/** The white card on the blue page around every sign-in step. */
export function AuthPage({
  title,
  description,
  focusTitle,
  children,
}: {
  title: string
  description?: ReactNode
  /** For what takes the place of a form. Screen readers then read it out. */
  focusTitle?: boolean
  children?: ReactNode
}) {
  return (
    <div className="grid gap-6 rounded-[20px] bg-card p-6 sm:p-10">
      <div className="grid gap-2">
        <h1
          ref={focusTitle ? focus : undefined}
          tabIndex={focusTitle ? -1 : undefined}
          className="text-[32px] leading-[1.1] font-bold tracking-[-0.03em] wrap-anywhere text-balance outline-none"
        >
          {title}
        </h1>
        {description && (
          <p className="leading-normal wrap-anywhere text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {children}
    </div>
  )
}

/** For a step that fails on the server. The logo above has the pug already. */
export function AuthFailed({ error }: { error: unknown }) {
  const { reason, button } = useTryAgain(error)
  return (
    <AuthPage title={failedTitle} description={reason}>
      {button}
    </AuthPage>
  )
}

/** The same in the widget, which stands in a company's own website. */
export function FailedCard({ error }: { error: unknown }) {
  const { reason, button } = useTryAgain(error)
  return (
    <div className="grid justify-items-start gap-1 rounded-2xl border border-border bg-card px-5 py-5">
      <h1 className="font-semibold">{failedTitle}</h1>
      <p className="mb-3 text-muted-foreground">{reason}</p>
      {button}
    </div>
  )
}

/** What browsers say when a request does not reach the server: Chrome and Edge,
 * Safari, and Firefox. */
const networkErrors = [
  'Failed to fetch',
  'Load failed',
  'NetworkError when attempting to fetch resource.',
]

export const isUnreachable = (error: unknown) =>
  error instanceof TypeError && networkErrors.includes(error.message)

/** Whether this is `errorMessage` of such an error, also with more after it. */
export const isAnswerLost = (message: string) => message.startsWith(unreachable)

export function errorMessage(error: unknown): string {
  if (isUnreachable(error)) {
    return unreachable
  }
  // What TanStack says about an answer it cannot read, such as an empty one.
  return error instanceof Error &&
    error.message &&
    !error.message.startsWith('Invariant failed')
    ? error.message
    : 'Something went wrong. Please try again.'
}
