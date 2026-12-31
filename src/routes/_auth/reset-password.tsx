import { Link, createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { z } from 'zod'
import { SubmitWithError } from '#/components/auth-page.tsx'
import { Field, unwrap, useForm } from '#/components/form.tsx'
import { AuthFailed, AuthPage } from '#/components/problem-page.tsx'
import { Button } from '#/components/ui/button.tsx'
import { authClient } from '#/lib/auth-client.ts'
import { getAuthConfig } from '#/lib/functions/session.ts'
import { localPathSchema, resetPasswordSchema } from '#/lib/schemas.ts'

export const Route = createFileRoute('/_auth/reset-password')({
  validateSearch: z.object({
    token: z.string().optional().catch(undefined),
    // Where people were going when they were asked to sign in.
    redirect: localPathSchema.optional().catch(undefined),
  }),
  loader: () => getAuthConfig(),
  head: () => ({
    meta: [
      { title: 'Choose a new password · HirePug' },
      // The address contains a secret token. Other sites must not see
      // it. Our own must: without HTTPS, that is all that proves a request is ours.
      { name: 'referrer', content: 'same-origin' },
    ],
  }),
  codeSplitGroupings: [['component']],
  component: ResetPassword,
  errorComponent: AuthFailed,
})

function ResetPassword() {
  const { microsoft } = Route.useLoaderData()
  const { token, redirect } = Route.useSearch()
  const [done, setDone] = useState<'all' | 'password' | 'link'>()
  const { form, errors, formError, pending } = useForm(
    resetPasswordSchema,
    async ({ password }) => {
      const answer = await authClient.resetPassword({
        newPassword: password,
        token,
      })
      if (answer.error?.code === 'PASSWORD_CHANGED') return setDone('password')
      // It expired or was used while the form was open.
      if (answer.error?.code === 'INVALID_TOKEN') return setDone('link')
      await unwrap(Promise.resolve(answer))
      setDone('all')
    },
  )

  const newLink = (
    <Button asChild>
      <Link to="/forgot-password" search={{ redirect }}>
        Get a new link
      </Link>
    </Button>
  )

  if (!token || done === 'link') {
    return (
      <AuthPage
        focusTitle={done === 'link'}
        title="This link does not work"
        description="It may have expired or been used already."
      >
        {newLink}
      </AuthPage>
    )
  }

  if (done === 'password') {
    return (
      <AuthPage
        focusTitle
        title="Your password is changed"
        description="But something went wrong after that. Someone could still be signed in, or sign in with Microsoft. Reset your password once more to be sure."
      >
        {newLink}
      </AuthPage>
    )
  }

  if (done) {
    return (
      <AuthPage
        focusTitle
        title="Your password is changed"
        description={
          microsoft
            ? 'You have been signed out everywhere. If Microsoft was connected to your account, it no longer is. Sign in with your new password.'
            : 'You have been signed out everywhere.'
        }
      >
        <Button asChild>
          <Link to="/sign-in" search={{ redirect }}>
            Sign in
          </Link>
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
