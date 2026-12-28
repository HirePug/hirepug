import type { ReactNode } from 'react'
import { Button } from '#/components/ui/button.tsx'

// Kept apart from auth-page.tsx: every page loads these, public ones included,
// and should not load the sign-in client with them.

/** A blue page with the pug, for addresses that lead nowhere. */
export function ProblemPage({
  title,
  children,
}: {
  title: string
  children?: ReactNode
}) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center bg-sky px-3 py-10 text-foreground">
      <div className="grid w-full max-w-[440px] justify-items-center gap-4 rounded-[20px] bg-card p-6 text-center sm:p-10">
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

const failedTitle = 'This page could not be loaded'

/** Nothing of the error itself: candidates see this too. */
export const failedText = (error: unknown) =>
  isUnreachable(error) ? errorMessage(error) : 'Please try again in a moment.'

/** Loads the same address again. A link, so that it also works before the page's
 * scripts have run. */
function TryAgain() {
  return (
    <Button asChild variant="outline">
      <a href="">Try again</a>
    </Button>
  )
}

/** For a page without a dashboard that fails. The server only shows it for a
 * route that names it itself: it does not look at the routes above. Such a route
 * also needs `codeSplitGroupings` without 'errorComponent'. Otherwise this is in
 * a script of its own, which cannot be loaded without a connection. */
export function FailedPage({ error }: { error: unknown }) {
  return (
    <ProblemPage title={failedTitle}>
      <p className="mb-2 leading-normal text-muted-foreground">
        {failedText(error)}
      </p>
      <TryAgain />
    </ProblemPage>
  )
}

/** The white card on the blue page around every sign-in step. */
export function AuthPage({
  title,
  description,
  children,
}: {
  title: string
  description?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="grid gap-6 rounded-[20px] bg-card p-6 sm:p-10">
      <div className="grid gap-2">
        <h1 className="text-[32px] leading-[1.1] font-bold tracking-[-0.03em] wrap-anywhere text-balance">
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
  return (
    <AuthPage title={failedTitle} description={failedText(error)}>
      <TryAgain />
    </AuthPage>
  )
}

/** The same in the widget, which stands in a company's own website. */
export function FailedCard({ error }: { error: unknown }) {
  return (
    <div className="grid justify-items-start gap-1 rounded-2xl border border-border bg-card px-5 py-5">
      <h1 className="font-semibold">{failedTitle}</h1>
      <p className="mb-3 text-muted-foreground">{failedText(error)}</p>
      <TryAgain />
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

export function errorMessage(error: unknown): string {
  if (isUnreachable(error)) {
    return 'HirePug could not be reached. Check your connection and try again.'
  }
  // What TanStack says about an answer it cannot read, such as an empty one.
  return error instanceof Error &&
    error.message &&
    !error.message.startsWith('Invariant failed')
    ? error.message
    : 'Something went wrong. Please try again.'
}
