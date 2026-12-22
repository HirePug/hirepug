import type { ReactNode } from 'react'
import { Button } from '#/components/ui/button.tsx'
import { authClient } from '#/lib/auth-client.ts'

/** The pug and the name, as at the top of the sidebar. */
export function Logo() {
  return (
    <span className="flex items-center gap-2.5 font-heading text-[23px] font-[750] tracking-[-0.03em]">
      <img src="/pug.svg" alt="" className="h-9 w-[50px] shrink-0" />
      HirePug
    </span>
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
        <h1 className="text-[32px] leading-[1.1] font-bold tracking-[-0.03em] text-balance">
          {title}
        </h1>
        {description && (
          <p className="leading-normal break-words text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {children}
    </div>
  )
}

/** A line of text under the card, such as "New to HirePug? Create an account". */
export function AuthNote({ children }: { children: ReactNode }) {
  return <p className="text-center leading-normal">{children}</p>
}

/** Links on these pages are blue and bold, as in the rest of the app. */
export const authLink =
  'font-semibold text-link underline-offset-2 hover:text-primary hover:underline'

export function GoogleButton({ callbackURL }: { callbackURL: string }) {
  return (
    <>
      <Button
        variant="outline"
        onClick={() =>
          authClient.signIn.social({
            provider: 'google',
            callbackURL,
            errorCallbackURL: '/sign-in',
          })
        }
      >
        Continue with Google
      </Button>
      <div className="flex items-center gap-3 text-[15px] text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
        or
      </div>
    </>
  )
}

/** Loads the next page fresh, so no data from another account stays in memory. */
export function goTo(path: string) {
  window.location.assign(path)
}

export async function signOut(next = '/sign-in') {
  await authClient.signOut()
  goTo(next)
}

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
