import { useEffect, useRef, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import {
  FormError,
  SubmitButton,
  errorMessage,
  unwrap,
} from '#/components/form.tsx'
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

/** False again when Back restores the page as it was left. */
function useUntilBack() {
  const state = useState(false)
  const set = state[1]
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) set(false)
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [set])
  return state
}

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
  /** Why an earlier attempt failed. `onAttempt` clears it. */
  error?: string
}) {
  const [message, setMessage] = useState<string>()
  const [pending, setPending] = useUntilBack()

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
        error={message ?? error}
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

/** For after signing in or up. `goOn` opens the next page, and the form waits
 * until then: a press while it loads would ask for the password again. When the
 * browser's Stop button ends that, `stopped` says so below the button, and
 * `onStop` clears what the page says about earlier attempts. Not every browser
 * tells: there, the form keeps waiting. */
export function useGoOn(next: string, onStop: () => void) {
  const [stopped, setStopped] = useUntilBack()
  const password = useRef<HTMLInputElement>(null)
  const line = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (stopped) line.current?.scrollIntoView({ block: 'nearest' })
  }, [stopped])

  // Back can restore the form as it was left.
  function emptyPassword() {
    if (password.current) password.current.value = ''
  }

  async function goOn() {
    emptyPassword()
    goTo(next)
    const wasStopped = await new Promise<boolean>((resolve) => {
      window.addEventListener('pageshow', () => resolve(false), { once: true })
      if ('navigation' in window) {
        navigation.addEventListener('navigateerror', () => resolve(true), {
          once: true,
        })
      }
    })
    if (!wasStopped) return
    setStopped(true)
    onStop()
  }

  return {
    password,
    goOn,
    stopped: (
      <FormError ref={line}>
        {stopped && (
          <>
            You are signed in, but the next page did not open.{' '}
            {/* Not a Link: this loads the page fresh, like `goTo`. */}
            <a href={next} onClick={emptyPassword} className={authLink}>
              Go on
            </a>
          </>
        )}
      </FormError>
    ),
  }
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
