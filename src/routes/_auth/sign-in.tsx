import { Link, createFileRoute, redirect } from '@tanstack/react-router'
import { z } from 'zod'
import {
  AuthNote,
  AuthPage,
  GoogleButton,
  authLink,
  goTo,
} from '#/components/auth-page.tsx'
import {
  Field,
  FormError,
  SubmitButton,
  unwrap,
  useForm,
} from '#/components/form.tsx'
import { authClient } from '#/lib/auth-client.ts'
import { getAuthConfig, viewerQuery } from '#/lib/functions/session.ts'
import { localPathSchema, signInSchema } from '#/lib/schemas.ts'

export const Route = createFileRoute('/_auth/sign-in')({
  validateSearch: z.object({
    redirect: localPathSchema.optional().catch(undefined),
    // Set by Better Auth when Google sign-in or a link fails.
    error: z.string().optional().catch(undefined),
  }),
  beforeLoad: async ({ context, search }) => {
    if (await context.queryClient.ensureQueryData(viewerQuery)) {
      throw redirect({ href: search.redirect ?? '/dashboard' })
    }
  },
  loader: () => getAuthConfig(),
  head: () => ({ meta: [{ title: 'Sign in · HirePug' }] }),
  component: SignIn,
})

const linkErrors: Record<string, string> = {
  account_not_linked:
    'An account with this email already exists. Sign in with your password.',
  token_expired: 'This link has expired. Sign in to get a new one.',
  invalid_token: 'This link is not valid. Sign in to get a new one.',
}

function SignIn() {
  const config = Route.useLoaderData()
  const search = Route.useSearch()
  const next = search.redirect ?? '/dashboard'
  // On HirePug Cloud, Google here only signs in to accounts that exist.
  const noAccount = search.error === 'signup_disabled'
  const invite = /^\/invite\/([^/]+)$/.exec(next)?.[1]
  const { form, errors, formError, pending } = useForm(
    signInSchema,
    async (data) => {
      await unwrap(authClient.signIn.email({ ...data, callbackURL: next }))
      goTo(next)
    },
  )

  return (
    <>
      <AuthPage title="Sign in">
        {config.google && (
          <GoogleButton
            callbackURL={next}
            errorCallbackURL={
              config.mustAgreeToTerms && search.redirect
                ? `/sign-in?redirect=${encodeURIComponent(search.redirect)}`
                : undefined
            }
          />
        )}
        <form {...form} className="grid gap-5">
          <Field
            label="Email"
            name="email"
            type="email"
            autoComplete="email"
            error={errors.email}
          />
          <Field
            label="Password"
            name="password"
            type="password"
            autoComplete="current-password"
            error={errors.password}
          />
          {/* On its own, so a wrong password does not take the link away. */}
          {noAccount && (
            <FormError>
              There is no account for this Google address yet.{' '}
              <Link to="/sign-up" search={{ invite }} className={authLink}>
                Create an account
              </Link>
            </FormError>
          )}
          <FormError>
            {formError ??
              (search.error &&
                !noAccount &&
                (linkErrors[search.error.toLowerCase()] ??
                  'That did not work. Please sign in again.'))}
          </FormError>
          <SubmitButton pending={pending}>Sign in</SubmitButton>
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
          <Link to="/sign-up" className={authLink}>
            Create an account
          </Link>
        </AuthNote>
      )}
    </>
  )
}
