import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  ConfirmButton,
  sayNotSaved,
  useAction,
  useRefusalToast,
  useReport,
  whileBusy,
} from '#/components/actions.tsx'
import { EmailNotSetUp } from '#/components/email-composer.tsx'
import {
  Field,
  FormError,
  SubmitButton,
  TextareaField,
  useForm,
} from '#/components/form.tsx'
import { PlusIcon, VideoIcon } from '#/components/icons.tsx'
import { Section, TextOrLink } from '#/components/page.tsx'
import { LocalTime, TimeZoneField, TimeZoneNote } from '#/components/time.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog.tsx'
import { orWithoutEmail } from '#/lib/email-limit.ts'
import {
  applicationQuery,
  closeInterview,
  saveInterview,
} from '#/lib/functions/applications.ts'
import type { ApplicationDetails } from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import {
  interviewSchema,
  interviewStatuses,
  toZonedTime,
} from '#/lib/interviews.ts'

type Interview = ApplicationDetails['interviews'][number] & {
  /** It was changed since it was loaded. Kept with what the browser remembers of
   * the page, so it is gone once that is loaded again. */
  isOutdated?: boolean
}

export function Interviews({
  application,
}: {
  application: ApplicationDetails
}) {
  const { canWork, job } = application
  const interviews: Interview[] = application.interviews
  const run = useAction(jobsKey)
  const [dialog, setDialog] = useState<{ interview?: Interview }>()
  // The interviews with a change on its way. Their dialog can be closed by now.
  const [saving, setSaving] = useState<string[]>([])
  // What opened the dialog, and gets the focus back.
  const opener = useRef<HTMLButtonElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const close = (interviewId: string, status: 'completed' | 'canceled') =>
    run(
      () =>
        closeInterview({
          data: { applicationId: application.id, interviewId, status },
        }),
      status === 'completed' ? 'Interview completed' : 'Interview canceled',
    )

  return (
    <Section id="interviews" title="Interviews">
      {interviews.length > 0 ? (
        <>
          <TimeZoneNote withRoom />
          <ul className="grid gap-3">
            {interviews.map((interview) => (
              <li
                key={interview.id}
                className="grid gap-1 rounded-2xl bg-tint px-4 py-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <VideoIcon className="size-5 text-link" />
                  <span className="font-semibold">
                    <LocalTime at={interview.startsAt} />
                  </span>
                  <Badge
                    variant={
                      interview.status === 'scheduled' ? 'secondary' : 'outline'
                    }
                  >
                    {interviewStatuses[interview.status]}
                  </Badge>
                </div>
                <p className="wrap-anywhere">
                  {interview.durationMinutes} minutes with{' '}
                  {interview.interviewers
                    .map((person) => person.name)
                    .join(', ') || 'nobody'}
                </p>
                {interview.locationOrLink && (
                  <p className="wrap-anywhere">
                    <TextOrLink text={interview.locationOrLink} />
                  </p>
                )}
                {interview.notes && (
                  <p className="wrap-anywhere whitespace-pre-line text-muted-foreground">
                    {interview.notes}
                  </p>
                )}
                {canWork && interview.status === 'scheduled' && (
                  <InterviewButtons>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-disabled={
                        saving.includes(interview.id) ||
                        interview.isOutdated === true
                      }
                      className={whileBusy}
                      onClick={(event) => {
                        // Its dialog would start with the old values.
                        if (
                          saving.includes(interview.id) ||
                          interview.isOutdated
                        )
                          return
                        opener.current = event.currentTarget
                        setDialog({ interview })
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-disabled={saving.includes(interview.id)}
                      className={whileBusy}
                      onClick={() => {
                        if (!saving.includes(interview.id))
                          void close(interview.id, 'completed')
                      }}
                    >
                      Mark completed
                    </Button>
                    <ConfirmButton
                      label="Cancel interview"
                      ariaLabel="Cancel interview"
                      title="Cancel this interview?"
                      description={
                        interview.invited
                          ? `${job.isSample ? 'The interviewers' : 'The candidate and the interviewers'} get an email that takes it out of their calendars.`
                          : 'Nobody gets an email, because no invitation was sent.'
                      }
                      busy={saving.includes(interview.id)}
                      onConfirm={() => close(interview.id, 'canceled')}
                    />
                  </InterviewButtons>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : (
        !canWork && <p className="text-muted-foreground">No interviews yet.</p>
      )}
      {canWork && (
        <Button
          ref={addButton}
          variant="secondary"
          size="sm"
          className="self-start"
          onClick={(event) => {
            opener.current = event.currentTarget
            setDialog({})
          }}
        >
          <PlusIcon />
          Add interview
        </Button>
      )}
      {canWork && dialog && (
        <InterviewDialog
          application={application}
          interview={dialog.interview}
          onSaving={(id, isSaving) =>
            setSaving((ids) =>
              isSaving ? [...ids, id] : ids.filter((other) => other !== id),
            )
          }
          returnFocus={() =>
            // "Edit" is gone once the interview is completed or canceled.
            (opener.current?.isConnected ? opener : addButton).current?.focus()
          }
          onClose={() => setDialog(undefined)}
        />
      )}
    </Section>
  )
}

/** The buttons of an interview. When they go away while one of them has the
 * focus, the box of the interview gets it. */
function InterviewButtons({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  // Not `useEffect`, which would find the buttons and the focus gone.
  useLayoutEffect(() => {
    const buttons = ref.current
    return () => {
      if (!buttons?.contains(document.activeElement)) return
      const box = buttons.closest('li')
      if (!box) return
      box.tabIndex = -1
      box.focus({ preventScroll: true })
    }
  }, [])
  return (
    <div ref={ref} className="-mx-3 -mb-1 flex flex-wrap">
      {children}
    </div>
  )
}

function InterviewDialog({
  application: { id: applicationId, candidate, job, team, viewerId },
  interview,
  onSaving,
  returnFocus,
  onClose,
}: {
  application: ApplicationDetails
  interview?: Interview
  /** Says when a change of an interview is on its way, and when it no longer is.
   * Kept by the page, because this dialog can be closed before the answer. */
  onSaving: (interviewId: string, isSaving: boolean) => void
  returnFocus: () => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const orRefused = useRefusalToast()
  const report = useReport(jobsKey)
  const start = interview && toZonedTime(interview.startsAt, interview.timeZone)
  const chosen = interview?.interviewers.map((person) => person.id) ?? [
    viewerId,
  ]
  const formRef = useRef<HTMLFormElement>(null)
  const { form, errors, formError, pending } = useForm(
    interviewSchema,
    async (input, raw) => {
      const interviewerIds = raw.getAll('interviewer').map(String)
      if (interviewerIds.length === 0) {
        throw new Error('Choose at least one interviewer.')
      }
      if (interview) onSaving(interview.id, true)
      try {
        await orRefused(
          saveInterview({
            data: {
              ...input,
              applicationId,
              interviewId: interview?.id,
              interviewerIds,
              sendEmail: raw.has('sendEmail'),
            },
          }),
        )
        // Before the reload, which can fail.
        if (interview) {
          queryClient.setQueryData(
            applicationQuery(applicationId).queryKey,
            (found) =>
              found && {
                ...found,
                interviews: found.interviews.map((row) =>
                  row.id === interview.id ? { ...row, isOutdated: true } : row,
                ),
              },
          )
        }
      } catch (error) {
        // A teammate may have closed it. The error does not wait for that.
        void queryClient.invalidateQueries({ queryKey: jobsKey })
        throw error
      } finally {
        if (interview) onSaving(interview.id, false)
      }
      await report('Interview saved')
      // Without its form, this dialog is closed. Another can be open by now.
      if (formRef.current) onClose()
    },
    (message) =>
      sayNotSaved(
        `The interview with ${candidate.fullName} was not saved.`,
        message,
      ),
  )
  const content = useRef<HTMLDivElement>(null)
  // The error makes the dialog longer, and would push the buttons out of view.
  useEffect(() => {
    if (formError) content.current?.scrollTo(0, content.current.scrollHeight)
  }, [formError])
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        ref={content}
        aria-describedby={undefined}
        className="max-h-[90svh] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {interview ? 'Edit interview' : 'Add interview'}
          </DialogTitle>
        </DialogHeader>
        <form {...form} ref={formRef} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Date"
              name="date"
              type="date"
              defaultValue={start?.date}
              error={errors.date}
            />
            <Field
              label="Start time"
              name="time"
              type="time"
              defaultValue={start?.time}
              error={errors.time}
            />
            <Field
              label="Length in minutes"
              name="durationMinutes"
              type="number"
              min={5}
              step={5}
              defaultValue={interview?.durationMinutes ?? 60}
              error={errors.durationMinutes}
            />
            <TimeZoneField
              name="timeZone"
              timeZone={interview?.timeZone}
              error={errors.timeZone}
            />
          </div>
          <fieldset>
            <legend className="mb-2 font-semibold">Interviewers</legend>
            <div className="grid max-h-44 gap-1 overflow-y-auto">
              {team.map((person) => (
                <label
                  key={person.id}
                  className="flex min-h-11 items-center gap-2.5"
                >
                  <input
                    type="checkbox"
                    name="interviewer"
                    value={person.id}
                    defaultChecked={chosen.includes(person.id)}
                    className="size-4 accent-primary"
                  />
                  {person.name}
                </label>
              ))}
            </div>
          </fieldset>
          <Field
            label="Location or meeting link (optional)"
            name="locationOrLink"
            defaultValue={interview?.locationOrLink}
            autoComplete="off"
            error={errors.locationOrLink}
          />
          <TextareaField
            label="Notes (optional)"
            name="notes"
            defaultValue={interview?.notes}
            error={errors.notes}
          />
          <label className="flex items-start gap-2.5 leading-normal">
            <input
              type="checkbox"
              name="sendEmail"
              // People who were invited should hear about changes.
              defaultChecked={interview?.invited}
              className="mt-1 size-4 shrink-0 accent-primary"
            />
            <span>
              {job.isSample
                ? 'Email the interviewers, with a calendar file. Sample candidates never get emails.'
                : 'Email the candidate and the interviewers, with a calendar file. The candidate does not see the notes.'}
            </span>
          </label>
          <EmailNotSetUp />
          <FormError>{orWithoutEmail(formError, 'save it')}</FormError>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <SubmitButton pending={pending}>Save</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
