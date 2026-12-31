import { Link, createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { z } from 'zod'
import { AuthNote, SubmitWithError, authLink } from '#/components/auth-page.tsx'
import { Field, unwrap, useForm } from '#/components/form.tsx'
import { AuthPage } from '#/components/problem-page.tsx'
import { authClient } from '#/lib/auth-client.ts'
import { forgotPasswordSchema, localPathSchema } from '#/lib/schemas.ts'

export const Route = createFileRoute('/_auth/forgot-password')({
  // Where people were going when they were asked to sign in.
  validateSearch: z.object({
    redirect: localPathSchema.optional().catch(undefined),
  }),
  head: () => ({ meta: [{ title: 'Reset your password · HirePug' }] }),
  component: ForgotPassword,
})

function ForgotPassword() {
  const { redirect } = Route.useSearch()
  const [sentTo, setSentTo] = useState<string>()
  const { form, errors, formError, pending } = useForm(
    forgotPasswordSchema,
    async ({ email }) => {
      await unwrap(
        authClient.requestPasswordReset({
          email,
          redirectTo: redirect
            ? `/reset-password?redirect=${encodeURIComponent(redirect)}`
            : '/reset-password',
        }),
      )
      setSentTo(email)
    },
  )

  if (sentTo) {
    return (
      <AuthPage
        title="Check your inbox"
        description={`If ${sentTo} has an account, we sent it a link to choose a new password.`}
      />
    )
  }

  return (
    <>
      <AuthPage
        title="Reset your password"
        description="Enter your email and we will send you a link."
      >
        <form {...form} className="grid gap-5">
          <Field
            label="Email"
            name="email"
            type="email"
            autoComplete="email"
            error={errors.email}
          />
          <SubmitWithError pending={pending} error={formError}>
            Send link
          </SubmitWithError>
        </form>
      </AuthPage>
      <AuthNote>
        <Link to="/sign-in" search={{ redirect }} className={authLink}>
          Back to sign in
        </Link>
      </AuthNote>
    </>
  )
}
