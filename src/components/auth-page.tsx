import { useQueryClient } from '@tanstack/react-query'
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
import { viewerQuery } from '#/lib/functions/session.ts'

/** The pug and the name, as at the top of the sidebar. */
export function Logo() {
  return (
    <span className="flex items-center gap-2.5 font-heading text-[23px] font-[750] tracking-[-0.03em]">
      <img
        src="/pug.svg"
        alt=""
        className="h-9 w-[50px] shrink-0"
        // Without a connection, the name stands in the centre by itself.
        onError={(event) => (event.currentTarget.hidden = true)}
      />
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

// Also when there is an account already, or none: only the email says so.
const linkSent = 'We sent a link to your email address. Open it to go on.'

/** For the line of a message, which scrolls into view when it is not. */
export function useInView(message: ReactNode) {
  const line = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (message) line.current?.scrollIntoView({ block: 'nearest' })
  }, [message])
  return line
}

/** Why a button failed. Stands below it, so that the button stays in place. Text
 * with a link must stay the same element, or each render scrolls to it. */
export function ButtonError({
  id,
  children,
}: {
  id?: string
  children?: ReactNode
}) {
  return (
    <FormError
      id={id}
      ref={useInView(children)}
      // Nothing went wrong, so not in red.
      className={children === linkSent ? 'text-foreground' : undefined}
    >
      {children}
    </FormError>
  )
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

/** What to say about an error that Google or Microsoft came back with, by its
 * code. */
export const providerErrors = new Map([
  [
    'account_not_linked',
    'An account with this email already exists. Sign in with your password, or reset it.',
  ],
  [
    'invite_only',
    'This instance is invite-only, and that email address was not invited.',
  ],
  ['email_not_verified', linkSent],
  // The same for everyone too.
  [
    'email_not_sent',
    'We could not send an email to your address. Please try again.',
  ],
  [
    'email_not_found',
    'That account has no email address. Use your email and a password instead.',
  ],
])

/** What to say about a code of two-factor sign-in, for `unwrap`. */
export const codeErrors = {
  INVALID_CODE: 'That code did not work. Check it and try again.',
  429: 'Too many tries. Wait a few seconds and try again.',
}

/** For when Back restores the page as it was left. */
export function useOnBack(onBack: () => void) {
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onBack()
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  })
}

const providers = [
  { id: 'google', name: 'Google' },
  { id: 'microsoft', name: 'Microsoft' },
] as const
type Provider = (typeof providers)[number]

export const providerErrorId = 'provider-error'

/** Google and Microsoft, when they are set up, and the line below them. */
export function ProviderButtons({
  config,
  callbackURL,
  errorCallbackURL,
  onAttempt,
  checkAgreed,
  error,
  onError,
}: {
  config: Record<Provider['id'], boolean>
  callbackURL: string
  /** This page, with what it needs to go on after a failure. */
  errorCallbackURL: string
  /** Clears what the page says about earlier attempts. */
  onAttempt: () => void
  /** Set where people must agree to the terms first. False stops the button. */
  checkAgreed?: () => boolean
  /** Why an earlier attempt failed. `onAttempt` clears it. */
  error?: ReactNode
  onError: (message: string) => void
}) {
  const [opening, setOpening] = useState<Provider['id']>()
  useOnBack(() => setOpening(undefined))
  const shown = providers.filter(({ id }) => config[id])
  if (shown.length === 0) return null

  async function open({ id, name }: Provider) {
    onAttempt()
    if (checkAgreed && !checkAgreed()) return
    setOpening(id)
    try {
      // Stays pending when this works: the browser is on its way there.
      await unwrap(
        authClient.signIn.social({
          provider: id,
          callbackURL,
          errorCallbackURL,
          ...(checkAgreed && {
            requestSignUp: true,
            additionalData: { agreeToTerms: true },
          }),
        }),
      )
    } catch {
      onError(`Could not open ${name}. Please try again.`)
      setOpening(undefined)
    }
  }

  return (
    <>
      <div className="grid gap-2">
        {shown.map((provider) => (
          <SubmitButton
            key={provider.id}
            type="button"
            variant="outline"
            pending={opening !== undefined}
            onClick={() => open(provider)}
          >
            {opening === provider.id
              ? `Opening ${provider.name}…`
              : `Continue with ${provider.name}`}
          </SubmitButton>
        ))}
        <ButtonError id={providerErrorId}>{error}</ButtonError>
      </div>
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
 * while `leaving`: a press while it loads would ask for the password again. When
 * the browser's Stop button ends that, `stopped` says so below the button, and
 * `onStop` clears what the page says about earlier attempts. Its link makes the
 * form wait too. Not every browser tells: there, the form keeps waiting. */
export function useGoOn(next: string, onStop: () => void) {
  const queryClient = useQueryClient()
  const [leaving, setLeaving] = useState(false)
  const [stopped, setStopped] = useState(false)
  const password = useRef<HTMLInputElement>(null)
  const line = useInView(stopped)
  const signedIn = useRef(false)
  const loading = useRef(false)
  // Who is signed in. The links to the other pages ask again.
  const forgetViewer = () =>
    queryClient.removeQueries({ queryKey: viewerQuery.queryKey })
  useOnBack(() => {
    forgetViewer()
    signedIn.current = false
    loading.current = false
    setLeaving(false)
    setStopped(false)
  })

  function leave() {
    // Back can restore the form as it was left.
    if (password.current) password.current.value = ''
    setLeaving(true)
  }

  useEffect(() => {
    if (!('navigation' in window)) return
    // Not for a link that opens in a new tab.
    const onNavigate = ({ destination }: NavigateEvent) => {
      // After signing out, Back can lead to the same page.
      if (!signedIn.current) return
      if (destination.url !== new URL(next, location.href).href) return
      loading.current = true
      leave()
    }
    const onError = () => {
      if (!loading.current) return
      loading.current = false
      // Also comes just before the `navigate` of a load that takes over, such as
      // the link's, or `goTo` after Better Auth's own.
      setTimeout(() => {
        if (loading.current) return
        setLeaving(false)
        setStopped(true)
        onStop()
      })
    }
    navigation.addEventListener('navigate', onNavigate)
    navigation.addEventListener('navigateerror', onError)
    return () => {
      navigation.removeEventListener('navigate', onNavigate)
      navigation.removeEventListener('navigateerror', onError)
    }
  })

  function goOn() {
    signedIn.current = true
    forgetViewer()
    leave()
    goTo(next)
  }

  return {
    password,
    goOn,
    leaving,
    stopped: (
      <FormError ref={line}>
        {stopped && (
          <>
            You are signed in, but the next page did not open.{' '}
            {/* Not a Link: this loads the page fresh, like `goTo`. */}
            <a href={next} className={authLink}>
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

/** For pages that have no floating messages. */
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
