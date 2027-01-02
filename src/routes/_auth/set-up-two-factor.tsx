import { createFileRoute, redirect } from '@tanstack/react-router'
import { z } from 'zod'
import { SignOutButton, goTo } from '#/components/auth-page.tsx'
import { Messages } from '#/components/messages.tsx'
import { OrganizationMenu } from '#/components/organization-menu.tsx'
import { AuthFailed, AuthPage } from '#/components/problem-page.tsx'
import { TwoFactorSection } from '#/components/two-factor.tsx'
import { twoFactorQuery, viewerQuery } from '#/lib/functions/session.ts'
import { setPageOwner } from '#/lib/page-organization.ts'
import { localPathSchema } from '#/lib/schemas.ts'
import { isOver } from '#/lib/two-factor-policy.ts'

/** In place of every page of an organization that requires two-factor sign-in,
 * once the time to set it up is over. */
export const Route = createFileRoute('/_auth/set-up-two-factor')({
  validateSearch: z.object({
    redirect: localPathSchema.optional().catch(undefined),
  }),
  // As in _app.tsx, or someone else who signs in meanwhile would set it up.
  context: ({ context: { queryClient } }) => {
    setPageOwner(queryClient.getQueryData(viewerQuery.queryKey))
  },
  beforeLoad: async ({ context, search }) => {
    const viewer = await context.queryClient.ensureQueryData(viewerQuery)
    const next = search.redirect ?? '/dashboard'
    if (!viewer) throw redirect({ to: '/sign-in', search: { redirect: next } })
    if (!viewer.organization || !isOver(viewer.organization.twoFactorDue)) {
      throw redirect({ href: next, reloadDocument: true })
    }
    const { organization, organizations } = viewer
    return { organization, organizations, next }
  },
  loader: ({ context: { queryClient } }) =>
    queryClient.ensureQueryData(twoFactorQuery),
  head: () => ({ meta: [{ title: 'Set up two-factor sign-in · HirePug' }] }),
  codeSplitGroupings: [['component']],
  component: SetUpTwoFactor,
  errorComponent: AuthFailed,
})

function SetUpTwoFactor() {
  const { organization, organizations, next } = Route.useRouteContext()
  return (
    <>
      {organizations.length > 1 && (
        <OrganizationMenu
          current={organization}
          organizations={organizations}
        />
      )}
      <AuthPage
        title={
          <>
            Set up <span className="whitespace-nowrap">two-factor sign-in</span>
          </>
        }
        description={`${organization.name} requires it. Set it up to open ${organization.name}.`}
      >
        {/* The card has its own room below. */}
        <div className="-mb-8">
          <TwoFactorSection
            next={{
              label: `Open ${organization.name}`,
              go: () => goTo(next),
            }}
          />
        </div>
      </AuthPage>
      <SignOutButton variant="link" className="justify-self-center" />
      <Messages className="" />
    </>
  )
}
