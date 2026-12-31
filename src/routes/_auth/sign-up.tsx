import { Link, createFileRoute, redirect } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { z } from 'zod'
import {
  AuthNote,
  ButtonError,
  ProviderButtons,
  authLink,
  providerErrorId,
  providerErrors,
  useGoOn,
  useOnBack,
} from '#/components/auth-page.tsx'
import { Field, SubmitButton, unwrap, useForm } from '#/components/form.tsx'
import { AuthFailed, AuthPage } from '#/components/problem-page.tsx'
import { authClient } from '#/lib/auth-client.ts'
import {
  getAuthConfig,
  getInvitation,
  viewerQuery,
} from '#/lib/functions/session.ts'
import { cloudSignUpSchema, signUpSchema, termsMessage } from '#/lib/schemas.ts'

export const Route = createFileRoute('/_auth/sign-up')({
  validateSearch: z.object({
    invite: z.uuid().optional().catch(undefined),
    // Set by Better Auth when Google or Microsoft fails.
    error: z.string().optional().catch(undefined),
  }),
  beforeLoad: async ({ context, search }) => {
    if (await context.queryClient.ensureQueryData(viewerQuery)) {
      // Loads fresh, like `goTo`: browsers may keep this page, see server.ts.
      throw redirect({
        href: search.invite ? `/invite/${search.invite}` : '/dashboard',
        reloadDocument: true,
      })
    }
  },
  loaderDeps: ({ search }) => ({ invite: search.invite }),
  loader: async ({ deps }) => {
    const [config, invitation] = await Promise.all([
      getAuthConfig(),
      deps.invite ? getInvitation({ data: { id: deps.invite } }) : null,
    ])
    return { config, invitation }
  },
  head: () => ({ meta: [{ title: 'Create an account · HirePug' }] }),
  codeSplitGroupings: [['component']],
  component: SignUp,
  errorComponent: AuthFailed,
})

/** What to say about an error that Google or Microsoft came back with. */
function errorText(error: string, onward: { redirect?: string }) {
  if (error === 'account_not_linked') {
    return (
      <>
        An account with this email already exists.{' '}
        <Link to="/sign-in" search={onward} className={authLink}>
          Sign in
        </Link>{' '}
        with your password, or{' '}
        <Link to="/forgot-password" search={onward} className={authLink}>
          reset it
        </Link>
        .
      </>
    )
  }
  return providerErrors.get(error) ?? 'That did not work. Please try again.'
}

function SignUp() {
  const { config, invitation } = Route.useLoaderData()
  const search = Route.useSearch()
  const [verifying, setVerifying] = useState<string>()
  const next = invitation ? `/invite/${invitation.id}` : '/dashboard'
  // For the pages that lead to `next` after signing in.
  const onward = invitation ? { redirect: next } : {}
  const terms = useRef<HTMLInputElement>(null)
  // Stands below Google and Microsoft. Goes away with the next attempt, or when
  // someone is signed in.
  const [error, setError] = useState<ReactNode>(
    () => search.error && errorText(search.error.toLowerCase(), onward),
  )
  const clearError = () => setError(undefined)
  const { password, goOn, leaving, stopped } = useGoOn(next, clearError)
  const { form, errors, setErrors, formError, clearErrors, pending } = useForm(
    config.mustAgreeToTerms ? cloudSignUpSchema : signUpSchema,
    async (data) => {
      const result = await unwrap(
        authClient.signUp.email({ ...data, callbackURL: next }),
      )
      if (result?.token) goOn()
      else setVerifying(data.email)
    },
  )
  const clearAll = () => {
    clearError()
    clearErrors()
  }
  useOnBack(clearAll)

  // Not below the checkbox, where it would move the button that was pressed.
  const refusedProvider = error === termsMessage
  function checkAgreed() {
    if (terms.current?.checked) return true
    setError(termsMessage)
    terms.current?.focus()
    return false
  }

  if (verifying) {
    return (
      <AuthPage
        title="Check your inbox"
        description={`We sent a link to ${verifying}. Open it to finish signing up.`}
      />
    )
  }

  const signInLink = (
    <AuthNote>
      Already have an account?{' '}
      <Link to="/sign-in" search={onward} className={authLink}>
        Sign in
      </Link>
    </AuthNote>
  )

  if (!config.canCreateOrganization && !invitation) {
    return (
      <>
        <AuthPage
          title="This instance is invite-only"
          description="Ask an owner or admin of your team to send you an invitation."
        />
        {signInLink}
      </>
    )
  }

  return (
    <>
      <AuthPage
        title="Create your account"
        description={
          invitation && `You are joining ${invitation.organizationName}.`
        }
      >
        {/* Above both ways to sign up, because it applies to both. */}
        {config.mustAgreeToTerms && (
          <div className="grid gap-2">
            <div className="flex items-start gap-3 text-[15px] leading-[1.45]">
              {/* The outline is not on the checkbox itself, which has one for
                  the focus. */}
              <span className="mt-px size-5 shrink-0 rounded-[4px] outline-destructive has-aria-invalid:outline-2">
                <input
                  ref={terms}
                  type="checkbox"
                  id="agree-to-terms"
                  name="agreeToTerms"
                  form="sign-up"
                  required
                  onChange={() => {
                    setErrors((now) => ({ ...now, agreeToTerms: undefined }))
                    if (refusedProvider) clearError()
                  }}
                  aria-invalid={
                    errors.agreeToTerms || refusedProvider ? true : undefined
                  }
                  aria-describedby={
                    errors.agreeToTerms
                      ? 'agree-to-terms-message'
                      : refusedProvider
                        ? providerErrorId
                        : undefined
                  }
                  className="block size-5 accent-primary"
                />
              </span>
              <p>
                <label htmlFor="agree-to-terms">
                  I agree to the{' '}
                  <a
                    href="https://hirepug.com/terms"
                    target="_blank"
                    rel="noopener"
                    className={authLink}
                  >
                    Terms of Service
                  </a>
                  .
                </label>{' '}
                Read the{' '}
                <a
                  href="https://hirepug.com/privacy"
                  target="_blank"
                  rel="noopener"
                  className={authLink}
                >
                  privacy policy
                </a>
                .
              </p>
            </div>
            {errors.agreeToTerms && (
              <p
                id="agree-to-terms-message"
                role="alert"
                className="text-[15px] leading-[1.45] font-semibold text-destructive"
              >
                {errors.agreeToTerms}
              </p>
            )}
          </div>
        )}
        <ProviderButtons
          config={config}
          callbackURL={next}
          errorCallbackURL={
            search.invite ? `/sign-up?invite=${search.invite}` : '/sign-up'
          }
          error={error}
          onError={setError}
          onAttempt={clearAll}
          checkAgreed={config.mustAgreeToTerms ? checkAgreed : undefined}
        />
        <form
          {...form}
          id="sign-up"
          onSubmitCapture={clearError}
          className="grid gap-5"
        >
          <Field
            label="Your name"
            name="name"
            autoComplete="name"
            error={errors.name}
          />
          <Field
            label="Work email"
            name="email"
            type="email"
            autoComplete="email"
            defaultValue={invitation?.email}
            readOnly={Boolean(invitation)}
            error={errors.email}
          />
          <Field
            ref={password}
            label="Password"
            name="password"
            type="password"
            autoComplete="new-password"
            hint="At least 8 characters."
            error={errors.password}
          />
          <div className="grid gap-2">
            <SubmitButton pending={pending || leaving}>
              Create account
            </SubmitButton>
            {stopped}
            <ButtonError>{formError}</ButtonError>
          </div>
        </form>
      </AuthPage>
      {signInLink}
    </>
  )
}
