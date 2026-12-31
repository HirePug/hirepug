import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useHydrated } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { ConfirmButton, useAction } from '#/components/actions.tsx'
import { StatusBadge } from '#/components/application-table.tsx'
import { AddressNote, Message } from '#/components/conversation.tsx'
import {
  FormError,
  SubmitButton,
  errorMessage,
  useForm,
} from '#/components/form.tsx'
import { BackIcon } from '#/components/icons.tsx'
import {
  EmptyState,
  NotFoundPart,
  PageTitle,
  notFoundTitle,
} from '#/components/page.tsx'
import { backLinkClass } from '#/components/person-header.tsx'
import { formatDate, useTimeZone } from '#/components/time.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog.tsx'
import { noLongerListed } from '#/lib/application.ts'
import {
  attachEmail,
  discardEmail,
  emailsToReviewQuery,
} from '#/lib/functions/emails.ts'
import type { EmailToReview } from '#/lib/functions/emails.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { isRefusal } from '#/lib/jobs.ts'

export const Route = createFileRoute('/_app/dashboard/candidates/needs-review')(
  {
    loader: ({ context }) =>
      context.queryClient.ensureQueryData(emailsToReviewQuery),
    head: ({ match }) => ({
      meta: [
        {
          title:
            match.status === 'notFound'
              ? notFoundTitle
              : 'Needs review · HirePug',
        },
      ],
    }),
    component: NeedsReview,
    notFoundComponent: NotFoundPart,
  },
)

function NeedsReview() {
  const {
    data: { emails, total },
  } = useSuspenseQuery(emailsToReviewQuery)
  const hydrated = useHydrated()
  // The application gets the email, so everything about jobs loads again.
  const run = useAction(jobsKey)
  const [attaching, setAttaching] = useState<EmailToReview>()
  const title = useRef<HTMLHeadingElement>(null)
  const list = useRef<HTMLOListElement>(null)
  const pressed = useRef<HTMLButtonElement>(null)
  /** The email that someone is dealing with, and its place in the list. */
  const current = useRef<{ id: string; index: number }>(undefined)

  /** Once it has left the list, and the focus with it: to the one that took its
   * place. */
  function focusNext() {
    if (!current.current) return
    const { index } = current.current
    current.current = undefined
    // Someone can have gone on to another control.
    if (document.activeElement !== document.body) return
    const next = list.current?.children[Math.min(index, emails.length - 1)]
    const place = next instanceof HTMLElement ? next : title.current
    place?.focus({ preventScroll: true })
    // After a long email, its start can be above the screen.
    if (place && place.getBoundingClientRect().top < 0) place.scrollIntoView()
  }
  useEffect(() => {
    // An open dialog keeps the focus until it closes.
    if (attaching || emails.some(({ id }) => id === current.current?.id)) return
    focusNext()
  }, [emails])

  return (
    <>
      <div className="flex flex-col gap-1">
        <Link to="/dashboard/candidates" className={backLinkClass}>
          <BackIcon />
          All candidates
        </Link>
        <PageTitle ref={title}>Needs review</PageTitle>
      </div>
      {emails.length === 0 ? (
        <EmptyState title="No emails to review">
          When a candidate writes and HirePug does not know which application
          the email is about, it appears here.
        </EmptyState>
      ) : (
        <>
          <div className="grid max-w-[65ch] gap-2">
            <p className="leading-normal">
              These emails came from a candidate's address, but HirePug does not
              know which application they are about. Attach each one, or discard
              it.
            </p>
            <AddressNote />
          </div>
          <ol ref={list} className="grid max-w-3xl grid-cols-1 gap-4">
            {emails.map((email, index) => {
              const { id, candidate } = email
              return (
                <Message
                  key={id}
                  email={email}
                  candidateEmail={candidate.email}
                  className="w-full max-w-none"
                >
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border pt-3">
                    <p className="min-w-0 wrap-anywhere">
                      Seems to be from{' '}
                      <Link
                        to="/dashboard/candidates/$candidateId"
                        params={{ candidateId: candidate.id }}
                        className="font-semibold text-link hover:text-primary"
                      >
                        {candidate.fullName}
                      </Link>
                    </p>
                    <div className="flex gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!hydrated}
                        onClick={(event) => {
                          pressed.current = event.currentTarget
                          current.current = { id, index }
                          setAttaching(email)
                        }}
                      >
                        Attach
                        <span className="sr-only">
                          {' '}
                          email from {candidate.fullName}
                        </span>
                      </Button>
                      <ConfirmButton
                        label="Discard"
                        ariaLabel={`Discard email from ${candidate.fullName}`}
                        title="Discard this email?"
                        description="This deletes it and its files for good."
                        onConfirm={() => {
                          current.current = { id, index }
                          void run(
                            () => discardEmail({ data: { emailId: id } }),
                            'Email discarded',
                          )
                        }}
                      />
                    </div>
                  </div>
                </Message>
              )
            })}
          </ol>
          {total > emails.length && (
            <p className="text-muted-foreground">
              Showing the newest {emails.length} of{' '}
              {total.toLocaleString('en-US')}. Attach or discard some to see the
              rest.
            </p>
          )}
        </>
      )}
      {attaching && (
        <AttachDialog
          // The latest, unless it has left the list.
          email={emails.find(({ id }) => id === attaching.id) ?? attaching}
          run={run}
          onClose={() => setAttaching(undefined)}
          onDealtWith={() =>
            setAttaching((open) =>
              open?.id === attaching.id ? undefined : open,
            )
          }
          onClosed={() => {
            if (pressed.current?.isConnected)
              pressed.current.focus({ preventScroll: true })
            else focusNext()
          }}
        />
      )}
    </>
  )
}

const attachSchema = z.object({
  applicationId: z.uuid('Choose an application.'),
})

/** What nobody can solve in the dialog. */
const finalErrors = [noLongerListed, 'Only owners and admins can do this.']

function AttachDialog({
  email: { id, subject, candidate, applications },
  run,
  onClose,
  onDealtWith,
  onClosed,
}: {
  email: EmailToReview
  run: ReturnType<typeof useAction>
  onClose: () => void
  /** Closes the dialog of this email, also one that was opened since. */
  onDealtWith: () => void
  /** Gives the focus back. */
  onClosed: () => void
}) {
  const timeZone = useTimeZone()
  const queryClient = useQueryClient()
  const element = useRef<HTMLFormElement>(null)
  // Not one that is left after the others have gone: nobody chose that.
  const [only] = useState(applications.length === 1 && applications[0]?.id)
  const { form, errors, formError, clearErrors, pending } = useForm(
    attachSchema,
    async ({ applicationId }, _, isOpen) => {
      const change = attachEmail({ data: { emailId: id, applicationId } })
      let dealtWith = true
      try {
        await change
      } catch (error) {
        const message = errorMessage(error)
        dealtWith = finalErrors.includes(message)
        // The application has gone, so show those that are left.
        if (isRefusal(message) && isOpen())
          await queryClient.invalidateQueries({ queryKey: jobsKey })
        // Someone can have closed this dialog by now, or left the page.
        if (!dealtWith && isOpen()) throw error
      }
      if (dealtWith) onDealtWith()
      const job = applications.find((row) => row.id === applicationId)
      await run(() => change, `Attached to ${job?.jobTitle}`)
      // Someone can have opened it again while the list loaded.
      if (dealtWith) onDealtWith()
    },
  )
  /** The bar at the bottom can cover a part of the application. */
  const showFocused = () =>
    element.current
      ?.querySelector('label:focus-within')
      ?.scrollIntoView({ block: 'nearest' })
  useEffect(() => {
    if (errors.applicationId) showFocused()
  }, [errors])
  const hasNone = applications.length === 0
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        className="max-h-[90svh] grid-cols-1 overflow-y-auto pb-0"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onClosed()
        }}
      >
        <DialogHeader>
          <DialogTitle className="pr-8">Attach this email</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            <span className="mb-1.5 line-clamp-2 font-medium text-foreground">
              {subject || '(no subject)'}
            </span>
            {hasNone
              ? `${candidate.fullName} has no application to attach it to, so you can only discard this email.`
              : `Choose which application of ${candidate.fullName} it is about. The people who work with candidates on that job can then read it.`}
          </DialogDescription>
        </DialogHeader>
        <form {...form} ref={element} className="grid grid-cols-1 gap-4">
          {!hasNone && (
            <fieldset
              className="min-w-0 border-t border-border"
              aria-describedby={errors.applicationId && 'application-message'}
              onChange={() => {
                clearErrors()
                showFocused()
              }}
              // The browser shows only the radio button, not its text.
              onKeyUp={({ key }) => {
                if (key === 'Tab') showFocused()
              }}
            >
              <legend className="sr-only">Application</legend>
              {applications.map((application) => (
                <label
                  key={application.id}
                  className="flex cursor-pointer scroll-mb-44 items-start gap-3.5 border-b border-border py-3"
                >
                  <input
                    type="radio"
                    name="applicationId"
                    value={application.id}
                    defaultChecked={application.id === only}
                    className="mt-px size-[22px] flex-none accent-primary"
                  />
                  <span className="grid min-w-0 gap-1 wrap-anywhere">
                    <span className="font-semibold">
                      {application.jobTitle}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px]">
                      <span className="min-w-0 text-muted-foreground">
                        Stage: {application.stage}
                      </span>
                      {application.status !== 'active' && (
                        <StatusBadge status={application.status} />
                      )}
                    </span>
                    <span className="text-[15px] text-muted-foreground">
                      Applied {formatDate(application.appliedAt, timeZone)}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {/* As wide as the dialog, with its padding below. What scrolls behind it
              fades out above, and the shadow hides a last line of it below. */}
          <div className="sticky bottom-0 -mx-7 grid gap-4 bg-background px-7 pb-7 shadow-[0_1px_var(--background)] before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-2.5 before:bg-linear-to-t before:from-background">
            {!hasNone && (
              <FormError>
                {errors.applicationId ? (
                  <span id="application-message">{errors.applicationId}</span>
                ) : (
                  formError
                )}
              </FormError>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  {hasNone ? 'Close' : 'Cancel'}
                </Button>
              </DialogClose>
              {!hasNone && (
                <SubmitButton pending={pending}>Attach email</SubmitButton>
              )}
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
