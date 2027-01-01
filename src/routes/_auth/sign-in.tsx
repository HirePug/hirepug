import { Link, createFileRoute, redirect } from '@tanstack/react-router'
import { useState } from 'react'
import { z } from 'zod'
import {
  AuthNote,
  ButtonError,
  ProviderButtons,
  authLink,
  providerErrors,
  useGoOn,
  useInView,
  useOnBack,
} from '#/components/auth-page.tsx'
import {
  Field,
  FormError,
  SubmitButton,
  unwrap,
  useForm,
} from '#/components/form.tsx'
import { AuthFailed, AuthPage } from '#/components/problem-page.tsx'
import { authClient } from '#/lib/auth-client.ts'
import { getAuthConfig, viewerQuery } from '#/lib/functions/session.ts'
import { localPathSchema, signInSchema } from '#/lib/schemas.ts'

export const Route = createFileRoute('/_auth/sign-in')({
  validateSearch: z.object({
    redirect: localPathSchema.optional().catch(undefined),
    // Set by Better Auth when Google, Microsoft or a link fails.
    error: z.string().optional().catch(undefined),
  }),
  beforeLoad: async ({ context, search }) => {
    const viewer = await context.queryClient.ensureQueryData(viewerQuery)
    if (viewer) {
      // Loads fresh, like `goTo`: browsers may keep this page, see server.ts.
      throw redirect({
        href: search.redirect ?? '/dashboard',
        reloadDocument: true,
      })
    }
  },
  loader: () => getAuthConfig(),
  head: () => ({ meta: [{ title: 'Sign in · HirePug' }] }),
  codeSplitGroupings: [['component']],
  component: SignIn,
  errorComponent: AuthFailed,
})

const errorTexts = new Map([
  ...providerErrors,
  ['token_expired', 'This link has expired. Sign in to get a new one.'],
  ['invalid_token', 'This link is not valid. Sign in to get a new one.'],
])

function SignIn() {
  const config = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const next = search.redirect ?? '/dashboard'
  // What people came back with, and why Google or Microsoft did not open. Both
  // go away with the next attempt, or when someone is signed in.
  const [error, setError] = useState(search.error)
  const [providerError, setProviderError] = useState<string>()
  // On HirePug Cloud, they only sign in here to accounts that exist.
  const noAccount = error === 'signup_disabled'
  const noAccountLine = useInView(noAccount)
  const invite = /^\/invite\/([^/]+)$/.exec(next)?.[1]
  const clearEarlier = () => {
    setError(undefined)
    setProviderError(undefined)
  }
  const { password, goOn, leaving, stopped } = useGoOn(next, clearEarlier)
  const { form, errors, formError, clearErrors, pending } = useForm(
    signInSchema,
    async (data, _, isOpen) => {
      const answer = await unwrap(
        authClient.signIn.email({ ...data, callbackURL: next }),
      )
      if (answer && 'twoFactorRedirect' in answer) {
        // Someone can be on another page by now.
        if (!isOpen()) return
        await navigate({
          to: '/two-factor',
          search: { redirect: search.redirect },
        })
      } else goOn()
    },
  )
  const clearAll = () => {
    clearEarlier()
    clearErrors()
  }
  useOnBack(clearAll)

  return (
    <>
      <AuthPage title="Sign in">
        <ProviderButtons
          config={config}
          callbackURL={next}
          errorCallbackURL={
            search.redirect
              ? `/sign-in?redirect=${encodeURIComponent(search.redirect)}`
              : '/sign-in'
          }
          onAttempt={clearAll}
          error={providerError}
          onError={setProviderError}
        />
        <form
          {...form}
          // Not the link to sign up: a wrong password does not take it away.
          onSubmitCapture={() =>
            noAccount ? setProviderError(undefined) : clearEarlier()
          }
          className="grid gap-5"
        >
          <Field
            label="Email"
            name="email"
            type="email"
            autoComplete="email"
            error={errors.email}
          />
          <Field
            ref={password}
            label="Password"
            name="password"
            type="password"
            autoComplete="current-password"
            error={errors.password}
          />
          {/* The errors stand below the button, so that it stays in place. */}
          <div className="grid gap-2">
            <SubmitButton pending={pending || leaving}>Sign in</SubmitButton>
            {stopped}
            {noAccount && (
              <FormError ref={noAccountLine}>
                There is no account for this email address yet.{' '}
                <Link to="/sign-up" search={{ invite }} className={authLink}>
                  Create an account
                </Link>
              </FormError>
            )}
            <ButtonError>
              {formError ??
                (error && !noAccount
                  ? (errorTexts.get(error.toLowerCase()) ??
                    'That did not work. Please sign in again.')
                  : undefined)}
            </ButtonError>
          </div>
        </form>
        <Link
          to="/forgot-password"
          search={{ redirect: search.redirect }}
          className={`justify-self-start ${authLink}`}
        >
          Forgot your password?
        </Link>
      </AuthPage>
      {config.canCreateOrganization && !noAccount && (
        <AuthNote>
          New to HirePug?{' '}
          <Link to="/sign-up" search={{ invite }} className={authLink}>
            Create an account
          </Link>
        </AuthNote>
      )}
    </>
  )
}
