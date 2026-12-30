import { Link, createFileRoute, redirect } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { z } from 'zod'
import {
  AuthNote,
  ButtonError,
  ProviderButtons,
  authLink,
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

function SignUp() {
  const { config, invitation } = Route.useLoaderData()
  const search = Route.useSearch()
  const [verifying, setVerifying] = useState<string>()
  const next = invitation ? `/invite/${invitation.id}` : '/dashboard'
  const terms = useRef<HTMLInputElement>(null)
  // Goes away when someone tries Google or Microsoft again, or is signed in.
  const [error, setError] = useState(search.error)
  const { password, goOn, leaving, stopped } = useGoOn(next, () =>
    setError(undefined),
  )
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
  useOnBack(() => {
    setError(undefined)
    clearErrors()
  })

  function checkAgreed() {
    if (terms.current?.checked) return true
    setErrors({ agreeToTerms: termsMessage })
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
      <Link
        to="/sign-in"
        search={invitation ? { redirect: next } : {}}
        className={authLink}
      >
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
              <input
                ref={terms}
                type="checkbox"
                id="agree-to-terms"
                name="agreeToTerms"
                form="sign-up"
                required
                onChange={() =>
                  setErrors((now) => ({ ...now, agreeToTerms: undefined }))
                }
                aria-invalid={errors.agreeToTerms ? true : undefined}
                aria-describedby={
                  errors.agreeToTerms ? 'agree-to-terms-message' : undefined
                }
                className="mt-px size-5 shrink-0 accent-primary"
              />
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
          error={
            error &&
            (providerErrors.get(error.toLowerCase()) ??
              'That did not work. Please try again.')
          }
          onAttempt={() => {
            setError(undefined)
            clearErrors()
          }}
          checkAgreed={config.mustAgreeToTerms ? checkAgreed : undefined}
        />
        <form {...form} id="sign-up" className="grid gap-5">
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
