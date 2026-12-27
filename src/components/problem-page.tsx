import type { ReactNode } from 'react'

// Kept apart from auth-page.tsx: the root route shows these on every page,
// public ones included, and should not load the sign-in client with them.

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
        <img src="/pug.svg" alt="" className="h-[60px] w-[84px]" />
        <h1 className="text-[32px] leading-[1.1] font-bold tracking-[-0.03em] text-balance">
          {title}
        </h1>
        {children}
      </div>
    </main>
  )
}

/** What browsers say when a request does not reach the server: Chrome and Edge,
 * Safari, and Firefox. */
const networkErrors = [
  'Failed to fetch',
  'Load failed',
  'NetworkError when attempting to fetch resource.',
]

export function errorMessage(error: unknown): string {
  if (error instanceof TypeError && networkErrors.includes(error.message)) {
    return 'HirePug could not be reached. Check your connection and try again.'
  }
  // What TanStack says about an answer it cannot read, such as an empty one.
  return error instanceof Error &&
    error.message &&
    !error.message.startsWith('Invariant failed')
    ? error.message
    : 'Something went wrong. Please try again.'
}
