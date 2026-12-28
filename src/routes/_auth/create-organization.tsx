import { createFileRoute, redirect } from '@tanstack/react-router'
import { useState } from 'react'
import {
  SignOutButton,
  SubmitWithError,
  goTo,
} from '#/components/auth-page.tsx'
import { Field, unwrap, useForm } from '#/components/form.tsx'
import { AuthFailed, AuthPage } from '#/components/problem-page.tsx'
import { SlugField } from '#/components/slug-field.tsx'
import { authClient } from '#/lib/auth-client.ts'
import { getAuthConfig, viewerQuery } from '#/lib/functions/session.ts'
import { createOrganizationSchema, slugify } from '#/lib/schemas.ts'

export const Route = createFileRoute('/_auth/create-organization')({
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(viewerQuery))) {
      throw redirect({ to: '/sign-in' })
    }
  },
  loader: () => getAuthConfig(),
  head: () => ({ meta: [{ title: 'Set up your company · HirePug' }] }),
  codeSplitGroupings: [['component']],
  component: CreateOrganization,
  errorComponent: AuthFailed,
})

function CreateOrganization() {
  const config = Route.useLoaderData()
  const [slug, setSlug] = useState('')
  const [slugEdited, setSlugEdited] = useState(false)
  const { form, errors, formError, pending } = useForm(
    createOrganizationSchema,
    async (data) => {
      await unwrap(authClient.organization.create(data))
      goTo('/dashboard')
    },
  )

  const signOutButton = (
    <div className="text-center">
      <SignOutButton variant="link" className="justify-self-center" />
    </div>
  )

  if (!config.canCreateOrganization) {
    return (
      <>
        <AuthPage
          title="This instance is invite-only"
          description="You are not on a team yet. Ask an owner or admin to send you an invitation."
        />
        {signOutButton}
      </>
    )
  }

  return (
    <>
      <AuthPage
        title="Set up your company"
        description="You can change both of these later."
      >
        <form {...form} className="grid min-w-0 gap-5">
          <Field
            label="Company name"
            name="name"
            autoComplete="organization"
            onChange={(event) => {
              if (!slugEdited) setSlug(slugify(event.target.value))
            }}
            error={errors.name}
          />
          <SlugField
            base={config.careersBase}
            value={slug}
            onChange={(value) => {
              setSlug(value)
              setSlugEdited(true)
            }}
            error={errors.slug}
          />
          <SubmitWithError pending={pending} error={formError}>
            Continue
          </SubmitWithError>
        </form>
      </AuthPage>
      {signOutButton}
    </>
  )
}
