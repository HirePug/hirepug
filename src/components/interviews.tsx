import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  ConfirmButton,
  useAction,
  useRefusalToast,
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
import { closeInterview, saveInterview } from '#/lib/functions/applications.ts'
import type { ApplicationDetails } from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import {
  interviewSchema,
  interviewStatuses,
  toZonedTime,
} from '#/lib/interviews.ts'

type Interview = ApplicationDetails['interviews'][number]

export function Interviews({
  application,
}: {
  application: ApplicationDetails
}) {
  const { interviews, canWork, job } = application
  const run = useAction(jobsKey)
  const [dialog, setDialog] = useState<{ interview?: Interview }>()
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
          <TimeZoneNote />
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
                  <div className="-mx-3 -mb-1 flex flex-wrap">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setDialog({ interview })}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => close(interview.id, 'completed')}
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
                      onConfirm={() => close(interview.id, 'canceled')}
                    />
                  </div>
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
          variant="secondary"
          size="sm"
          className="self-start"
          onClick={() => setDialog({})}
        >
          <PlusIcon />
          Add interview
        </Button>
      )}
      {canWork && dialog && (
        <InterviewDialog
          application={application}
          interview={dialog.interview}
          onClose={() => setDialog(undefined)}
        />
      )}
    </Section>
  )
}

function InterviewDialog({
  application: { id: applicationId, job, team, viewerId },
  interview,
  onClose,
}: {
  application: ApplicationDetails
  interview?: Interview
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const orRefused = useRefusalToast()
  const start = interview && toZonedTime(interview.startsAt, interview.timeZone)
  const chosen = interview?.interviewers.map((person) => person.id) ?? [
    viewerId,
  ]
  const { form, errors, formError, pending } = useForm(
    interviewSchema,
    async (input, raw) => {
      const interviewerIds = raw.getAll('interviewer').map(String)
      if (interviewerIds.length === 0) {
        throw new Error('Choose at least one interviewer.')
      }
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
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.success('Interview saved')
      onClose()
    },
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
      >
        <DialogHeader>
          <DialogTitle>
            {interview ? 'Edit interview' : 'Add interview'}
          </DialogTitle>
        </DialogHeader>
        <form {...form} className="grid gap-4">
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
