import { Link, createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { ButtonError, SignOutButton, goTo } from '#/components/auth-page.tsx'
import { SubmitButton, errorMessage, unwrap } from '#/components/form.tsx'
import { AuthFailed, AuthPage } from '#/components/problem-page.tsx'
import { Button } from '#/components/ui/button.tsx'
import { authClient } from '#/lib/auth-client.ts'
import { getInvitation, viewerQuery } from '#/lib/functions/session.ts'

export const Route = createFileRoute('/_auth/invite/$invitationId')({
  loader: async ({ context, params }) => {
    const [viewer, invitation] = await Promise.all([
      context.queryClient.ensureQueryData(viewerQuery),
      getInvitation({ data: { id: params.invitationId } }),
    ])
    return { viewerEmail: viewer?.user.email, invitation }
  },
  head: () => ({
    meta: [
      { title: 'Join your team · HirePug' },
      { name: 'robots', content: 'noindex' },
      // The address is the secret that proves the invitation. Other sites must not see
      // it. Our own must: without HTTPS, that is all that proves a request is ours.
      { name: 'referrer', content: 'same-origin' },
    ],
  }),
  codeSplitGroupings: [['component']],
  component: Invite,
  errorComponent: AuthFailed,
})

function Invite() {
  const { viewerEmail, invitation } = Route.useLoaderData()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const [joined, setJoined] = useState(false)

  if (!invitation) {
    return (
      <AuthPage
        title="This invitation does not work"
        description="It may have expired, been revoked or been used already. Ask your team for a new one."
      />
    )
  }

  const { id, email, organizationName, inviterName } = invitation
  const here = `/invite/${id}`

  async function accept() {
    setError(undefined)
    setPending(true)
    try {
      const answer = await authClient.organization.acceptInvitation({
        invitationId: id,
      })
      setJoined(answer.error?.code === 'JOINED_WITHOUT_JOB')
      await unwrap(Promise.resolve(answer))
      goTo('/dashboard')
    } catch (cause) {
      setError(errorMessage(cause))
      setPending(false)
    }
  }

  return (
    <AuthPage
      title={`Join ${organizationName}`}
      description={`${inviterName} invited ${email} to manage hiring together on HirePug.`}
    >
      {!viewerEmail ? (
        <div className="grid gap-3">
          <Button asChild>
            <Link to="/sign-up" search={{ invite: id }}>
              Create an account
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link to="/sign-in" search={{ redirect: here }}>
              I already have an account
            </Link>
          </Button>
        </div>
      ) : viewerEmail.toLowerCase() === email.toLowerCase() ? (
        <div className="grid gap-2">
          {joined ? (
            <Button asChild>
              {/* Loads fresh, like `goTo`. Takes over the focus of the button. */}
              <a href="/dashboard" ref={(link) => link?.focus()}>
                Go to Home
              </a>
            </Button>
          ) : (
            <SubmitButton onClick={accept} pending={pending}>
              Accept invitation
            </SubmitButton>
          )}
          <ButtonError>{error}</ButtonError>
        </div>
      ) : (
        <div className="grid gap-3">
          <p className="leading-normal wrap-anywhere">
            You are signed in as {viewerEmail}. Sign out, then open this
            invitation with {email}.
          </p>
          <SignOutButton next={here} />
        </div>
      )}
    </AuthPage>
  )
}
