import { useQueryClient } from '@tanstack/react-query'
import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  ConfirmButton,
  sayNotSaved,
  useAction,
  useNotUpdated,
  useRefusalToast,
  useReport,
  whileBusy,
} from '#/components/actions.tsx'
import { EmailNotSetUp } from '#/components/email-composer.tsx'
import {
  InviteCandidateBox,
  PlaceFields,
} from '#/components/event-template-form.tsx'
import {
  Field,
  FormError,
  SubmitButton,
  TextareaField,
  errorMessage,
  useForm,
} from '#/components/form.tsx'
import { PlusIcon, placeIcons } from '#/components/icons.tsx'
import { RsvpBadges } from '#/components/interview-row.tsx'
import { Section, TextOrLink } from '#/components/page.tsx'
import { LocalTime, TimeZoneField, TimeZoneNote } from '#/components/time.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Dialog,
  DialogBottom,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  fieldsAboveBottom,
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
  candidateInvited,
  interviewChanged,
  interviewNotLoaded,
  interviewSchema,
  interviewStatuses,
  maxAttempts,
  placeOf,
  toZonedTime,
} from '#/lib/interviews.ts'
import type { InterviewVersion, LocationType } from '#/lib/interviews.ts'
import { keysOf } from '#/lib/jobs.ts'

type Interview = ApplicationDetails['interviews'][number] & {
  /** It was changed since it was loaded, or may have been. Kept with what the
   * browser remembers of the page, so it is gone once that is loaded again. */
  isOutdated?: boolean
}

type EventTemplate = NonNullable<
  ApplicationDetails['stages'][number]['eventTemplate']
>

export function Interviews({
  application,
}: {
  application: ApplicationDetails
}) {
  const { canWork } = application
  const interviews: Interview[] = application.interviews
  const queryClient = useQueryClient()
  const run = useAction(jobsKey)
  const { remember, say } = useNotUpdated()
  const [dialog, setDialog] = useState<{ interview?: Interview }>()
  // The interviews with a change on its way. Their dialog can be closed by now.
  const [saving, setSaving] = useState<string[]>([])
  // What opened the dialog, and gets the focus back.
  const opener = useRef<HTMLButtonElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const markSaving = (id: string) => setSaving((ids) => [...ids, id])
  const unmarkSaving = (id: string) =>
    // Once the page shows what the answer changed.
    setTimeout(() => setSaving((ids) => ids.filter((other) => other !== id)))
  const close = async (
    interviewId: string,
    status: 'completed' | 'canceled',
  ) => {
    markSaving(interviewId)
    await run(
      () =>
        closeInterview({
          data: { applicationId: application.id, interviewId, status },
        }),
      status === 'completed' ? 'Interview completed' : 'Interview canceled',
    )
    unmarkSaving(interviewId)
  }
  const edit = (interview: Interview, button: HTMLButtonElement) => {
    if (saving.includes(interview.id)) return
    if (interview.isOutdated) {
      // Its dialog would start with the old values.
      const { queryKey } = applicationQuery(application.id)
      const state = queryClient.getQueryState(queryKey)
      // Without an error, the reload after the change is still on its way.
      if (state?.error || state?.fetchStatus === 'idle') {
        remember(queryClient.getQueryCache().findAll({ queryKey }))
        say()
      }
      return
    }
    opener.current = button
    setDialog({ interview })
  }

  return (
    <Section id="interviews" title="Interviews">
      {interviews.length > 0 ? (
        <>
          <TimeZoneNote withRoom />
          <ul className="grid gap-3">
            {interviews.map((interview) => {
              const Icon = placeIcons[interview.locationType]
              const place = placeOf(
                interview.locationType,
                interview.locationOrLink,
              )
              return (
                <li
                  key={interview.id}
                  className="grid gap-1 rounded-2xl bg-tint px-4 py-3"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Icon className="size-5 text-link" />
                    <span className="font-semibold">
                      <LocalTime at={interview.startsAt} />
                    </span>
                    <div
                      // "Team only" stays beside the status.
                      className={
                        interview.includeCandidate
                          ? 'contents'
                          : 'flex flex-wrap gap-2'
                      }
                    >
                      <Badge
                        variant={
                          interview.status === 'scheduled'
                            ? 'secondary'
                            : 'outline'
                        }
                      >
                        {interviewStatuses[interview.status]}
                      </Badge>
                      <RsvpBadges
                        interview={interview}
                        isOpen={interview.status === 'scheduled'}
                      />
                    </div>
                  </div>
                  <p className="wrap-anywhere">
                    {interview.durationMinutes} minutes with{' '}
                    {interview.interviewers
                      .map((person) => person.name)
                      .join(', ') || 'nobody'}
                  </p>
                  {place && (
                    <p className="wrap-anywhere">
                      <TextOrLink text={place} />
                    </p>
                  )}
                  <TextBlock
                    title="Instructions"
                    text={interview.instructions}
                  />
                  <TextBlock
                    title="Notes"
                    text={interview.notes}
                    className="text-muted-foreground"
                  />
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
                        onClick={(event) =>
                          edit(interview, event.currentTarget)
                        }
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
                        cancelLabel="Keep it"
                        description={
                          interview.invited
                            ? `${interview.candidateInvited ? 'The candidate and the interviewers' : 'The interviewers'} get an email that takes it out of their calendars.`
                            : 'Nobody gets an email, because no invitation was sent.'
                        }
                        busy={saving.includes(interview.id)}
                        onConfirm={() => close(interview.id, 'canceled')}
                      />
                    </InterviewButtons>
                  )}
                </li>
              )
            })}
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
          interview={
            interviews.find(({ id }) => id === dialog.interview?.id) ??
            dialog.interview
          }
          onSaving={markSaving}
          onAnswer={unmarkSaving}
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

/** A text of an interview under its own heading, so that nobody takes the notes
 * for a part of the instructions. */
function TextBlock({
  title,
  text,
  className = '',
}: {
  title: string
  text: string
  className?: string
}) {
  return (
    text && (
      <div className="py-1">
        <h3 className="text-[15px] font-semibold">{title}</h3>
        <p className={`wrap-anywhere whitespace-pre-line ${className}`}>
          {text}
        </p>
      </div>
    )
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

/** What the form of an interview starts with. */
const fieldsOf = (interview: Interview) => ({
  ...toZonedTime(interview.startsAt, interview.timeZone),
  timeZone: interview.timeZone,
  durationMinutes: String(interview.durationMinutes),
  locationOrLink: interview.locationOrLink,
  instructions: interview.instructions,
  notes: interview.notes,
})

/** The same for a new one, in a stage with or without an event template. */
const newFields = (template: EventTemplate | null) => ({
  durationMinutes: String(template?.durationMinutes ?? 60),
  locationOrLink: template?.location ?? '',
  instructions: template?.instructions ?? '',
})

function InterviewDialog({
  application: {
    id: applicationId,
    candidate,
    job,
    stageId,
    stages,
    team,
    viewerId,
  },
  interview,
  onSaving,
  onAnswer,
  returnFocus,
  onClose,
}: {
  application: ApplicationDetails
  interview?: Interview
  /** Called when a change of an interview is on its way. Kept by the page, because
   * this dialog can be closed before the answer. */
  onSaving: (interviewId: string) => void
  /** Called when it no longer is. */
  onAnswer: (interviewId: string) => void
  returnFocus: () => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const orRefused = useRefusalToast()
  const report = useReport(jobsKey)
  const template = interview
    ? null
    : (stages.find(({ id }) => id === stageId)?.eventTemplate ?? null)
  const fields: Partial<ReturnType<typeof fieldsOf>> = interview
    ? fieldsOf(interview)
    : newFields(template)
  // Only what someone chose here, so that the rest follows a newer version.
  const [chosenType, setChosenType] = useState<LocationType>()
  const [chosenInvite, setChosenInvite] = useState<boolean>()
  const locationType =
    chosenType ?? (interview ?? template)?.locationType ?? 'video'
  const candidateKnows = interview?.candidateInvited ?? false
  const includeCandidate =
    candidateKnows ||
    (chosenInvite ?? (interview ?? template)?.includeCandidate ?? true)
  const chosen = interview?.interviewers.map((person) => person.id) ?? [
    viewerId,
  ]
  const formRef = useRef<HTMLFormElement>(null)
  // A teammate changed it meanwhile, or moved the candidate to another stage. Saving
  // would put the old values back. What someone changed here stays.
  const shown = useRef({ interview, fields })
  useLayoutEffect(() => {
    const { interview: before, fields: was } = shown.current
    shown.current = { interview, fields }
    const form = formRef.current
    if (!form) return
    for (const name of keysOf(was)) {
      const field = form.querySelector<HTMLInputElement>(`[name=${name}]`)
      const now = fields[name]
      if (field && now !== undefined && field.value === was[name])
        field.value = now
    }
    if (!interview || !before) return
    for (const box of form.querySelectorAll<HTMLInputElement>(
      '[name=interviewer], [name=sendEmail]',
    )) {
      const isOn = ({ invited, interviewers }: Interview) =>
        box.name === 'sendEmail'
          ? invited
          : interviewers.some(({ id }) => id === box.value)
      if (box.checked === isOn(before)) box.checked = isOn(interview)
    }
  }, [interview, template])
  // What was sent from here. An answer can be lost, and what is stored is then the
  // viewer's own.
  const attempts = useRef<InterviewVersion[]>([])
  const { queryKey } = applicationQuery(applicationId)
  /** Until the page has loaded it again. */
  const markOutdated = () =>
    interview &&
    queryClient.setQueryData(
      queryKey,
      (found) =>
        found && {
          ...found,
          interviews: found.interviews.map((row) =>
            row.id === interview.id ? { ...row, isOutdated: true } : row,
          ),
        },
    )
  const isMarked = () =>
    queryClient
      .getQueryData(queryKey)
      ?.interviews.some(
        (row: Interview) => row.id === interview?.id && row.isOutdated,
      )
  const { form, errors, formError, pending } = useForm(
    interviewSchema,
    async (input, raw) => {
      // In one order, so that the same version is never sent twice below.
      const interviewerIds = raw.getAll('interviewer').map(String).sort()
      if (interviewerIds.length === 0) {
        throw new Error('Choose at least one interviewer.')
      }
      if (interview) onSaving(interview.id)
      const earlier = attempts.current
      const version = { ...input, includeCandidate, interviewerIds }
      attempts.current = [
        ...earlier.filter(
          (other) => JSON.stringify(other) !== JSON.stringify(version),
        ),
        version,
      ].slice(-maxAttempts)
      try {
        await orRefused(
          saveInterview({
            data: {
              ...input,
              includeCandidate,
              applicationId,
              interview: interview && {
                ...fieldsOf(interview),
                id: interview.id,
                locationType: interview.locationType,
                includeCandidate: interview.includeCandidate,
                interviewerIds: chosen,
                attempts: earlier,
              },
              interviewerIds,
              sendEmail: raw.has('sendEmail'),
            },
          }),
        )
        // Before the reload, which can fail.
        markOutdated()
      } catch (error) {
        // It can be saved all the same, when only the answer was lost.
        markOutdated()
        // A teammate may have closed it. The error does not wait for that.
        const reload = queryClient.invalidateQueries({ queryKey: jobsKey })
        // But the form follows a newer version before Save works again.
        if (errorMessage(error) === interviewChanged) {
          await reload
          if (isMarked()) throw new Error(interviewNotLoaded)
        }
        throw error
      } finally {
        if (interview) onAnswer(interview.id)
      }
      await report('Interview saved')
      // Without its form, this dialog is closed. Another can be open by now.
      if (formRef.current) onClose()
    },
    (message) =>
      sayNotSaved(
        `The interview with ${candidate.fullName} was not saved.`,
        [interviewChanged, interviewNotLoaded].includes(message)
          ? 'It has changed in the meantime.'
          : message,
      ),
  )
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        // Without the line about the event template, nothing describes it.
        {...(!template && { 'aria-describedby': undefined })}
        className={fieldsAboveBottom}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {interview ? 'Edit interview' : 'Add interview'}
          </DialogTitle>
          {template && (
            <DialogDescription className="wrap-anywhere">
              Filled in from the event template "{template.name}".
            </DialogDescription>
          )}
        </DialogHeader>
        <form {...form} ref={formRef} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Date"
              name="date"
              type="date"
              defaultValue={fields.date}
              error={errors.date}
            />
            <Field
              label="Start time"
              name="time"
              type="time"
              defaultValue={fields.time}
              error={errors.time}
            />
            <Field
              label="Length in minutes"
              name="durationMinutes"
              type="number"
              min={5}
              step={5}
              defaultValue={fields.durationMinutes}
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
          <PlaceFields
            type={locationType}
            onTypeChange={setChosenType}
            includeCandidate={includeCandidate}
            typeError={errors.locationType}
            place={{
              name: 'locationOrLink',
              defaultValue: fields.locationOrLink,
              error: errors.locationOrLink,
            }}
            instructions={{
              name: 'instructions',
              defaultValue: fields.instructions,
              error: errors.instructions,
            }}
          />
          <TextareaField
            label="Notes (optional)"
            name="notes"
            defaultValue={fields.notes}
            error={errors.notes}
          />
          <InviteCandidateBox
            checked={includeCandidate}
            disabled={candidateKnows}
            hint={candidateKnows && candidateInvited}
            onChange={setChosenInvite}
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
                : includeCandidate
                  ? 'Email the candidate and the interviewers, with a calendar file. The candidate does not see the notes.'
                  : 'Email the interviewers, with a calendar file.'}
            </span>
          </label>
          <EmailNotSetUp />
          <DialogBottom>
            <FormError>{orWithoutEmail(formError, 'save it')}</FormError>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
              <SubmitButton pending={pending}>Save</SubmitButton>
            </DialogFooter>
          </DialogBottom>
        </form>
      </DialogContent>
    </Dialog>
  )
}
