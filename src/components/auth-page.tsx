import { useEffect, useRef, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import {
  FormError,
  SubmitButton,
  errorMessage,
  unwrap,
} from '#/components/form.tsx'
import {
  TryAgain,
  failedText,
  failedTitle,
} from '#/components/problem-page.tsx'
import type { Button } from '#/components/ui/button.tsx'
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

/** A line of text under the card, such as "New to HirePug? Create an account". */
export function AuthNote({ children }: { children: ReactNode }) {
  return <p className="text-center leading-normal">{children}</p>
}

/** Links on these pages are blue and bold, as in the rest of the app. */
export const authLink =
  'font-semibold text-link underline-offset-2 hover:text-primary hover:underline'

/** Why a button failed. Stands below it, so that the button stays in place, and
 * scrolls into view when it is not. */
export function ButtonError({ children }: { children?: string }) {
  const line = useRef<HTMLParagraphElement>(null)
  // What came with the address is not the answer to a press.
  const first = useRef(children)
  useEffect(() => {
    if (children && children !== first.current) {
      line.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [children])
  return <FormError ref={line}>{children}</FormError>
}

export function SubmitWithError({
  error,
  ...button
}: ComponentProps<typeof SubmitButton> & { error?: string }) {
  return (
    <div className="grid gap-2">
      <SubmitButton {...button} />
      <ButtonError>{error}</ButtonError>
    </div>
  )
}

/** What to say about an error that Google sign-in came back with, by its code. */
export const googleErrors = new Map([
  [
    'account_not_linked',
    'An account with this email already exists. Sign in with your password.',
  ],
  [
    'invite_only',
    'This instance is invite-only, and that Google address was not invited.',
  ],
])

export function GoogleButton({
  callbackURL,
  errorCallbackURL,
  onAttempt,
  checkAgreed,
  error,
}: {
  callbackURL: string
  /** This page, with what it needs to go on after Google failed. */
  errorCallbackURL: string
  /** Clears what the page says about earlier attempts. */
  onAttempt: () => void
  /** Set where people must agree to the terms first. False stops the button. */
  checkAgreed?: () => boolean
  /** Why the last attempt failed. Goes away on the next one. */
  error?: string
}) {
  const [message, setMessage] = useState(error)
  const [pending, setPending] = useState(false)

  // Back from Google can restore this page as it was left: still waiting.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setPending(false)
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [])

  async function openGoogle() {
    setMessage(undefined)
    onAttempt()
    if (checkAgreed && !checkAgreed()) return
    setPending(true)
    try {
      // Stays pending when this works: the browser is on its way to Google.
      await unwrap(
        authClient.signIn.social({
          provider: 'google',
          callbackURL,
          errorCallbackURL,
          ...(checkAgreed && {
            requestSignUp: true,
            additionalData: { agreeToTerms: true },
          }),
        }),
      )
    } catch {
      setMessage('Could not open Google. Please try again.')
      setPending(false)
    }
  }

  return (
    <>
      <SubmitWithError
        type="button"
        variant="outline"
        pending={pending}
        error={message}
        onClick={openGoogle}
      >
        {pending ? 'Opening Google…' : 'Continue with Google'}
      </SubmitWithError>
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

/** Goes on after signing in or up. Back can restore the form as it was left, so
 * the password goes first. The form waits until then: a press while the next
 * page loads would ask for the password again. Throws when the browser's Stop
 * button ends that. Not every browser says so: there, the form keeps waiting. */
export async function goOn(path: string, password: HTMLInputElement | null) {
  if (password) password.value = ''
  goTo(path)
  await new Promise((resolve, reject) => {
    window.addEventListener('pageshow', resolve, { once: true })
    if ('navigation' in window) {
      const onStop = () =>
        reject(
          new Error(
            'You are signed in, but the next page did not open. Reload this page to go on.',
          ),
        )
      navigation.addEventListener('navigateerror', onStop, { once: true })
    }
  })
}

/** Leaves the page to the caller. When it fails, the error says so. */
export async function signOut() {
  try {
    await unwrap(authClient.signOut())
  } catch (error) {
    throw new Error(`You are not signed out yet. ${errorMessage(error)}`)
  }
}

/** For pages that have no messages at the top. */
export function SignOutButton({
  next = '/sign-in',
  ...button
}: ComponentProps<typeof Button> & { next?: string }) {
  const [error, setError] = useState<string>()
  return (
    <SubmitWithError
      {...button}
      type="button"
      pending={false}
      error={error}
      onClick={() => {
        setError(undefined)
        signOut().then(
          () => goTo(next),
          (cause) => setError(errorMessage(cause)),
        )
      }}
    >
      Sign out
    </SubmitWithError>
  )
}
