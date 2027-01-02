import { createFileRoute } from '@tanstack/react-router'
import { useLayoutEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { CareersLayout, CareersTitle } from '#/components/careers.tsx'
import { FormError, SubmitButton, useForm } from '#/components/form.tsx'
import { FailedPage, NotFoundPage } from '#/components/problem-page.tsx'
import { getRsvpPage, sendRsvp } from '#/lib/functions/careers.ts'

// Where a candidate answers the invitation to an interview. The links are only in
// that email, see server/rsvp-link.ts.

export const Route = createFileRoute('/rsvp/$token')({
  loader: ({ params }) => getRsvpPage({ data: params }),
  // Back never shows the answer as it was before.
  gcTime: 0,
  headers: () => ({ 'Cache-Control': 'private, no-store' }),
  head: ({ loaderData }) => ({
    meta: [
      ...(loaderData
        ? [{ title: `Your interview · ${loaderData.organization.name}` }]
        : []),
      { name: 'robots', content: 'noindex' },
    ],
  }),
  codeSplitGroupings: [['component']],
  component: Rsvp,
  errorComponent: FailedPage,
  notFoundComponent: () => <NotFoundPage />,
})

const verbs = { accepted: 'Accept', declined: 'Decline' }

function Rsvp() {
  const { linkAnswer, ...opened } = Route.useLoaderData()
  const { token } = Route.useParams()
  /** The interview as it was after the last press. */
  const [saved, setSaved] = useState<typeof opened>()
  const [hasAnswered, setHasAnswered] = useState(false)
  const { organization, jobTitle, when, durationMinutes, answer, startsAt } =
    saved ?? opened
  const next =
    answer === 'pending'
      ? linkAnswer
      : answer === 'accepted'
        ? 'declined'
        : 'accepted'
  // After their own answer, the other one is not the next step.
  const isAsked = next === linkAnswer && !hasAnswered
  const { form, formError, pending } = useForm(z.object({}), async () => {
    const now = await sendRsvp({ data: { token, answer: next, startsAt } })
    setSaved(now)
    setHasAnswered(now.answer === next)
    if (now.answer !== next)
      throw new Error(
        'The time of this interview has changed. Check the new time, then answer again.',
      )
  })
  const message = useRef<HTMLParagraphElement>(null)
  // After `SubmitButton`, which gives itself the focus back.
  useLayoutEffect(() => {
    if (saved) message.current?.focus()
  }, [saved])

  return (
    <CareersLayout organization={organization}>
      <div className="grid gap-6 wrap-anywhere">
        <div className="grid gap-3">
          <CareersTitle>Your interview</CareersTitle>
          <p className="text-[17px] text-muted-foreground">{jobTitle}</p>
        </div>
        <div className="grid gap-5 rounded-2xl border border-border p-5 text-[17px] sm:p-8">
          <dl className="grid gap-1">
            <div>
              <dt className="inline font-semibold">When:</dt>{' '}
              <dd className="inline font-sans">{when}</dd>
            </div>
            <div>
              <dt className="inline font-semibold">Length:</dt>{' '}
              <dd className="inline font-sans">{durationMinutes} minutes</dd>
            </div>
          </dl>
          {answer !== 'pending' && (
            // Screen readers read it out when it gets the focus.
            <p ref={message} tabIndex={-1} className="outline-none">
              <span className="font-semibold">
                You {answer} this interview.
              </span>
              {answer === 'declined' && (
                <> To find another time, reply to the invitation email.</>
              )}
            </p>
          )}
          <form {...form} className="grid justify-items-start gap-3">
            <FormError>{formError}</FormError>
            <SubmitButton
              pending={pending}
              variant={isAsked ? 'default' : 'outline'}
              onClick={(event) => {
                // The second half of a double click would take the answer back.
                if (saved && event.detail > 1) event.preventDefault()
              }}
            >
              {pending
                ? 'Saving…'
                : `${verbs[next]} ${isAsked ? 'interview' : 'instead'}`}
            </SubmitButton>
          </form>
        </div>
      </div>
    </CareersLayout>
  )
}
