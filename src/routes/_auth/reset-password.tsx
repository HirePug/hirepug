import { Link, createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { z } from 'zod'
import { SubmitWithError } from '#/components/auth-page.tsx'
import { Field, unwrap, useForm } from '#/components/form.tsx'
import { AuthPage } from '#/components/problem-page.tsx'
import { Button } from '#/components/ui/button.tsx'
import { authClient } from '#/lib/auth-client.ts'
import { resetPasswordSchema } from '#/lib/schemas.ts'

export const Route = createFileRoute('/_auth/reset-password')({
  validateSearch: z.object({ token: z.string().optional().catch(undefined) }),
  head: () => ({
    meta: [
      { title: 'Choose a new password · HirePug' },
      // The address contains a secret token. Other sites must not see
      // it. Our own must: without HTTPS, that is all that proves a request is ours.
      { name: 'referrer', content: 'same-origin' },
    ],
  }),
  component: ResetPassword,
})

function ResetPassword() {
  const { token } = Route.useSearch()
  const [done, setDone] = useState(false)
  const { form, errors, formError, pending } = useForm(
    resetPasswordSchema,
    async ({ password }) => {
      await unwrap(authClient.resetPassword({ newPassword: password, token }))
      setDone(true)
    },
  )

  if (!token) {
    return (
      <AuthPage
        title="This link does not work"
        description="It may have expired or been used already."
      >
        <Button asChild>
          <Link to="/forgot-password">Get a new link</Link>
        </Button>
      </AuthPage>
    )
  }

  if (done) {
    return (
      <AuthPage
        title="Your password is changed"
        description="You have been signed out everywhere."
      >
        <Button asChild>
          <Link to="/sign-in">Sign in</Link>
        </Button>
      </AuthPage>
    )
  }

  return (
    <AuthPage title="Choose a new password">
      <form {...form} className="grid gap-5">
        <Field
          label="New password"
          name="password"
          type="password"
          autoComplete="new-password"
          hint="At least 8 characters."
          error={errors.password}
        />
        <SubmitWithError pending={pending} error={formError}>
          Change password
        </SubmitWithError>
      </form>
    </AuthPage>
  )
}
