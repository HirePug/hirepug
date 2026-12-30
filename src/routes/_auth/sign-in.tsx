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
    const viewer = await context.queryClient.ensureQueryData({
      ...viewerQuery,
      // Fails without a connection, instead of waiting for it to come back.
      networkMode: 'always',
    })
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
  const next = search.redirect ?? '/dashboard'
  // Goes away when someone tries Google or Microsoft again, or is signed in.
  const [error, setError] = useState(search.error)
  // On HirePug Cloud, they only sign in here to accounts that exist.
  const noAccount = error === 'signup_disabled'
  const invite = /^\/invite\/([^/]+)$/.exec(next)?.[1]
  const { password, goOn, stopped } = useGoOn(next, () => setError(undefined))
  const { form, errors, formError, clearErrors, pending } = useForm(
    signInSchema,
    async (data) => {
      await unwrap(authClient.signIn.email({ ...data, callbackURL: next }))
      await goOn()
    },
  )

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
          onAttempt={() => {
            setError(undefined)
            clearErrors()
          }}
        />
        <form {...form} className="grid gap-5">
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
            <SubmitButton pending={pending}>Sign in</SubmitButton>
            {stopped}
            {/* On its own, so a wrong password does not take the link away. */}
            {noAccount && (
              <FormError>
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
