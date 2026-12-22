import { Link, createFileRoute, redirect } from '@tanstack/react-router'
import { useState } from 'react'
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
import {
  getAuthConfig,
  getInvitation,
  viewerQuery,
} from '#/lib/functions/session.ts'
import { signUpSchema } from '#/lib/schemas.ts'

export const Route = createFileRoute('/_auth/sign-up')({
  validateSearch: z.object({ invite: z.uuid().optional().catch(undefined) }),
  beforeLoad: async ({ context }) => {
    if (await context.queryClient.ensureQueryData(viewerQuery)) {
      throw redirect({ to: '/dashboard' })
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
  component: SignUp,
})

function SignUp() {
  const { config, invitation } = Route.useLoaderData()
  const [verifying, setVerifying] = useState<string>()
  const next = invitation ? `/invite/${invitation.id}` : '/dashboard'
  const { form, errors, formError, pending } = useForm(
    signUpSchema,
    async (data) => {
      const result = await unwrap(
        authClient.signUp.email({ ...data, callbackURL: next }),
      )
      if (result?.token) goTo(next)
      else setVerifying(data.email)
    },
  )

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
        {config.google && <GoogleButton callbackURL={next} />}
        <form {...form} className="grid gap-5">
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
            label="Password"
            name="password"
            type="password"
            autoComplete="new-password"
            hint="At least 8 characters."
            error={errors.password}
          />
          <FormError>{formError}</FormError>
          <SubmitButton pending={pending}>Create account</SubmitButton>
        </form>
      </AuthPage>
      {signInLink}
    </>
  )
}
