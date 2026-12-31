import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useHydrated } from '@tanstack/react-router'
import { Clock } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, RefObject } from 'react'
import { toast } from 'sonner'
import { sayNotSaved, useRefusalToast } from '#/components/actions.tsx'
import { keepInPlace, olderUnreadId } from '#/components/conversation.tsx'
import {
  EmailAttachments,
  unlessStopped,
  useAttachments,
} from '#/components/email-attachments.tsx'
import {
  Field,
  FieldShell,
  FormError,
  NativeSelectField,
  SubmitButton,
  errorMessage,
  useForm,
} from '#/components/form.tsx'
import {
  PlaceholderInput,
  PlaceholderTextarea,
} from '#/components/placeholder-picker.tsx'
import { isAnswerLost, isUnreachable } from '#/components/problem-page.tsx'
import { TimeZoneNote, viewerTimeZone } from '#/components/time.tsx'
import { Button } from '#/components/ui/button.tsx'
import type { Attachment } from '#/lib/application.ts'
import {
  emailsLeftText,
  isOverLimit,
  isSavedBefore,
} from '#/lib/email-limit.ts'
import {
  emailSchema,
  fillTemplate,
  firstName,
  isUnsent,
  replySubject,
  scheduledEmailSchema,
  senderRefused,
} from '#/lib/email-templates.ts'
import {
  applicationQuery,
  sendCandidateEmail,
} from '#/lib/functions/applications.ts'
import type { ApplicationDetails } from '#/lib/functions/applications.ts'
import { templatesQuery } from '#/lib/functions/emails.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { toZonedTime } from '#/lib/interviews.ts'

/** Says so when this instance prints emails instead of sending them. */
export function EmailNotSetUp() {
  const { data } = useQuery(templatesQuery)
  if (data?.emailIsSetUp !== false) return null
  return (
    <p className="rounded-2xl bg-cream px-4 py-3 leading-normal">
      Email is not set up on this server. Messages only appear in its log.
    </p>
  )
}

/** The fields of an email. */
export function EmailFields({
  subject,
  body,
  signature,
  errors,
  readOnly,
}: {
  subject?: string
  body?: string
  /** What HirePug adds below the message. */
  signature?: string
  errors: Record<string, string | undefined>
  readOnly?: boolean
}) {
  return (
    <>
      <FieldShell label="Subject" name="subject" error={errors.subject}>
        {(props) => (
          <PlaceholderInput
            {...props}
            readOnly={readOnly}
            autoComplete="off"
            defaultValue={subject}
          />
        )}
      </FieldShell>
      <FieldShell
        label="Message"
        name="body"
        error={errors.body}
        hint="Type [ here or in the subject to add a detail, such as the first name. HirePug fills it in for each person."
      >
        {(props) => (
          <PlaceholderTextarea
            {...props}
            readOnly={readOnly}
            className="min-h-48"
            defaultValue={body}
          />
        )}
      </FieldShell>
      {signature && (
        <div className="grid gap-1.5">
          <p className="text-[15px] leading-tight font-semibold">Signature</p>
          <p className="leading-normal wrap-anywhere whitespace-pre-line text-muted-foreground">
            {signature}
          </p>
        </div>
      )}
    </>
  )
}

/** For a menu in a form that sends: Enter on a closed one would submit it. */
const ignoreEnter = (event: KeyboardEvent) => {
  if (event.key === 'Enter') event.preventDefault()
}

/** Puts the text and the files of a template into the form around it. */
export function TemplateField({
  files,
  onFiles,
  fill = (text) => text,
  noSubject = '',
  disabled,
}: {
  files: Attachment[]
  onFiles: (files: Attachment[]) => void
  /** Fills in the placeholders. Without this, they stay. */
  fill?: (text: string) => string
  /** The subject without one of a template. */
  noSubject?: string
  disabled: boolean
}) {
  const { data } = useQuery(templatesQuery)
  const [templateId, setTemplateId] = useState('')

  function choose(nextId: string, form: HTMLFormElement | null) {
    setTemplateId(nextId)
    const template = data?.templates.find((row) => row.id === nextId)
    // Those of the template have no `file`.
    onFiles([...files.filter(({ file }) => file), ...(template?.files ?? [])])
    // Not as the default values: the page asks before it drops what differs
    // from those.
    const texts = {
      subject: fill(template?.subject ?? '') || noSubject,
      body: fill(template?.body ?? ''),
    }
    for (const [name, text] of Object.entries(texts)) {
      const field = form?.elements.namedItem(name)
      if (
        field instanceof HTMLInputElement ||
        field instanceof HTMLTextAreaElement
      )
        field.value = text
    }
  }

  return (
    <NativeSelectField
      label="Template"
      name="template"
      hint="Choosing a template replaces the text below, and adds its files."
      value={templateId}
      disabled={disabled}
      onKeyDown={ignoreEnter}
      onChange={({ target }) => choose(target.value, target.form)}
    >
      <option value="">None</option>
      {data?.templates.map((row) => (
        <option key={row.id} value={row.id}>
          {row.name}
        </option>
      ))}
    </NativeSelectField>
  )
}

/** When a scheduled email goes, in the viewer's time zone. Only once React is
 * ready, because the server does not know that zone. */
export function ScheduleFields({
  at,
  errors,
  disabled,
}: {
  /** Tomorrow at 09:00 without this. */
  at?: Date
  errors: Record<string, string | undefined>
  disabled: boolean
}) {
  const [start] = useState(() => {
    const zoned = toZonedTime(at ?? new Date(), viewerTimeZone())
    if (at) return zoned
    const tomorrow = new Date(`${zoned.date}T00:00:00Z`)
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)
    return { date: tomorrow.toISOString().slice(0, 10), time: '09:00' }
  })
  return (
    <div className="grid gap-2">
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field
          label="Date"
          name="date"
          type="date"
          readOnly={disabled}
          defaultValue={start.date}
          error={errors.date}
        />
        <Field
          label="Time"
          name="time"
          type="time"
          readOnly={disabled}
          defaultValue={start.time}
          error={errors.time}
        />
      </div>
      <TimeZoneNote />
    </div>
  )
}

/** Lets a form send its email again after a failure, and nobody gets it twice,
 * for as long as the form is open. */
export function useSendOnce() {
  const requestId = useRef('')
  // Not from the error, which goes away with the next press or change.
  const [mayBeSaved, setMayBeSaved] = useState(false)
  const sendOnce = async <T,>(
    isOpen: () => boolean,
    send: (requestId: string) => Promise<T>,
  ) => {
    // Browsers offer `crypto.randomUUID` only over HTTPS.
    requestId.current ||= crypto.getRandomValues(new Uint32Array(4)).join('-')
    try {
      return await send(requestId.current)
    } catch (error) {
      const message = errorMessage(error)
      // The next press is for a new email.
      if (isSavedBefore(message)) {
        requestId.current = ''
        setMayBeSaved(false)
      }
      if (isUnreachable(error)) {
        setMayBeSaved(true)
        if (isOpen())
          throw new Error(`${message} Trying again does not send it twice.`)
      }
      throw error
    }
  }
  return { sendOnce, mayBeSaved }
}

/** Says that an email failed when nobody sees its form. `unsure` is for a lost
 * answer: the email can have been saved. */
export const sayNotSent = (what: string, unsure: string, message: string) =>
  isSavedBefore(message)
    ? toast.error(message)
    : sayNotSaved(isAnswerLost(message) ? unsure : what, message)

type Sender = { id: string; name: string; signature?: string }
type Senders = (Sender & { email: string })[]

/** Whose name an email carries: a choice from who can write to the candidates. */
export function useSender(
  senders: Senders,
  start: Sender,
  /** Says that an email can't carry someone's name. */
  refusalOf = ({ name }: Sender) =>
    senderRefused.replace('This person', () => name),
) {
  const queryClient = useQueryClient()
  const orRefused = useRefusalToast()
  const [chosen, setChosen] = useState(start)
  const listed = senders.find((person) => person.id === chosen.id)
  return {
    from: listed ?? chosen,
    // Someone else took them off the job. They stay chosen until the person who
    // writes chooses someone else.
    gone: listed ? undefined : chosen,
    refusal: refusalOf(chosen),
    choose: (id: string) =>
      setChosen(senders.find((person) => person.id === id) ?? chosen),
    /** Waits for a save. Its error names the person if they are refused. */
    orRefused: async (save: Promise<unknown>) => {
      try {
        await orRefused(save)
      } catch (error) {
        if (errorMessage(error) !== senderRefused) throw error
        // First, so that the list is up to date when the form says so.
        await queryClient.invalidateQueries({ queryKey: jobsKey })
        throw new Error(refusalOf(chosen))
      }
    },
  }
}

export function SenderField({
  sender: { from, gone, refusal, choose },
  senders,
  viewerId,
  disabled,
  formError,
  onChange,
}: {
  sender: ReturnType<typeof useSender>
  senders: Senders
  viewerId: string
  disabled: boolean
  formError?: string
  onChange: () => void
}) {
  return (
    <NativeSelectField
      label="From"
      name="sendAs"
      value={from.id}
      disabled={disabled}
      aria-invalid={gone && true}
      // Not twice: the form can say it too, beside its button.
      error={gone && formError !== refusal ? refusal : undefined}
      onKeyDown={ignoreEnter}
      onChange={(event) => {
        choose(event.target.value)
        onChange()
      }}
    >
      {gone && <option value={gone.id}>{gone.name}</option>}
      {senders.map((person) => (
        <option key={person.id} value={person.id}>
          {person.name}
          {senders.filter(({ name }) => name === person.name).length > 1 &&
            ` (${person.email})`}
          {person.id === viewerId && ' (you)'}
        </option>
      ))}
    </NativeSelectField>
  )
}

/** Writes to the candidate, under the conversation with them. */
export function EmailComposer({
  application: {
    id,
    candidate,
    job,
    company,
    receivesAnswers,
    emails,
    emailsLeft,
    senders,
    viewerId,
  },
  form: element,
  afterSending,
  onSent,
}: {
  application: ApplicationDetails
  form: RefObject<HTMLFormElement | null>
  /** Whether it takes the place of the form of an email that was just sent. */
  afterSending: boolean
  onSent: () => void
}) {
  const queryClient = useQueryClient()
  const [files, setFiles] = useState<Attachment[]>([])
  const attachments = useAttachments(files)
  const changeFiles = (next: Attachment[]) => {
    setFiles(next)
    clearErrors()
  }
  // An email that arrives while someone writes does not change it.
  const [subject] = useState(() =>
    replySubject(emails.find(({ status }) => !isUnsent(status))?.subject ?? ''),
  )
  const hydrated = useHydrated()
  // The viewer is the first one.
  const sender = useSender(senders, senders[0] ?? { id: viewerId, name: 'You' })
  const { from } = sender
  const [scheduling, setScheduling] = useState(false)
  const leftText = (left: ApplicationDetails['emailsLeft'] | undefined) =>
    left ? emailsLeftText(left) : ''
  const left = leftText(emailsLeft)
  const [shownLeft, setShownLeft] = useState(left)
  // What was left when the limit refused an email.
  const [refusedAt, setRefusedAt] = useState('')
  const done = scheduling ? 'scheduled' : 'sent'
  const sayFailed = (message: string) =>
    sayNotSent(
      `The email was not ${done}.`,
      `The email may not have been ${done}.`,
      message,
    )
  const { sendOnce, mayBeSaved } = useSendOnce()
  const { form, errors, clearErrors, formError, pending } = useForm(
    scheduling
      ? // Its time can pass before someone tries again.
        scheduledEmailSchema(viewerTimeZone(), mayBeSaved)
      : emailSchema,
    async (email, _, isOpen) => {
      try {
        await sender.orRefused(
          sendOnce(isOpen, (requestId) =>
            sendCandidateEmail({
              data: {
                applicationId: id,
                sendAs: from.id,
                files,
                requestId,
                ...email,
              },
            }),
          ),
        )
      } catch (error) {
        const message = errorMessage(error)
        // First, so that the first version is on the page when the form says so.
        if (isSavedBefore(message))
          await queryClient.invalidateQueries({ queryKey: jobsKey })
        // The page has loaded this by now, but may not show it yet.
        const { queryKey } = applicationQuery(id)
        setRefusedAt(leftText(queryClient.getQueryData(queryKey)?.emailsLeft))
        // In another tab of the timeline, nobody sees the form.
        if (isOpen() && !element.current?.checkVisibility()) sayFailed(message)
        if (isOpen() && attachments.refuse(message)) return
        throw error
      }
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.success('sendAt' in email ? 'Email scheduled' : 'Email queued')
      onSent()
    },
    sayFailed,
  )
  const overLimit = isOverLimit(formError ?? '')
  // The refusal is about a number that has changed since, unless it is about
  // another day.
  if (left !== shownLeft) {
    setShownLeft(left)
    if (overLimit && !scheduling && left !== refusedAt) clearErrors()
  }
  useEffect(() => {
    // Someone can be in another field or tab by now.
    if (afterSending && document.activeElement?.contains(element.current))
      messageOf(element)?.focus({ preventScroll: true })
  }, [afterSending, element])

  return (
    <form
      {...form}
      onSubmit={unlessStopped(attachments, form.onSubmit)}
      ref={element}
      aria-label="New email"
      className="grid scroll-m-3 gap-4 rounded-2xl border p-3"
    >
      <p className="text-[15px] wrap-anywhere text-muted-foreground">
        To {candidate.email}.{' '}
        {receivesAnswers
          ? 'Answers appear here.'
          : from.id !== viewerId
            ? `Answers go to ${from.name}'s inbox.`
            : 'Answers go to your own inbox.'}
      </p>
      <EmailNotSetUp />
      <SenderField
        sender={sender}
        senders={senders}
        viewerId={viewerId}
        // A choice from before the page is ready would not count.
        disabled={pending || !hydrated}
        formError={formError}
        onChange={clearErrors}
      />
      <TemplateField
        files={files}
        onFiles={changeFiles}
        fill={(text) =>
          fillTemplate(text, {
            candidate_first_name: firstName(candidate.fullName),
            candidate_full_name: candidate.fullName,
            job_title: job.title,
            company_name: company,
          })
        }
        noSubject={subject}
        // Before the page is ready, a template would not fill in anything.
        disabled={pending || !hydrated}
      />
      {/* What is typed while it is sent would be lost. */}
      <EmailFields
        subject={subject}
        signature={from.signature}
        errors={errors}
        readOnly={pending}
      />
      <EmailAttachments
        attachments={attachments}
        disabled={pending}
        onChange={changeFiles}
      />
      {scheduling && <ScheduleFields errors={errors} disabled={pending} />}
      {/* About today, so not for an email that goes on another day. */}
      {left && !overLimit && !scheduling && (
        <p className="text-[15px] leading-normal text-muted-foreground">
          {left}
        </p>
      )}
      <FormError>{formError}</FormError>
      <div className="flex flex-wrap gap-2 sm:gap-3">
        {/* As wide for both, so that the button beside it stays in place. */}
        <SubmitButton
          pending={pending}
          size="sm"
          className="min-w-37 px-3.5 sm:min-w-40"
        >
          {scheduling
            ? pending
              ? 'Scheduling…'
              : 'Schedule email'
            : pending
              ? 'Sending…'
              : 'Send'}
        </SubmitButton>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-sm:pr-3 max-sm:has-[>svg]:pl-2.5"
          aria-expanded={scheduling}
          // The server does not know the viewer's time zone.
          disabled={pending || !hydrated}
          onClick={(event) =>
            keepInPlace(event.currentTarget, () => {
              setScheduling(!scheduling)
              clearErrors()
            })
          }
        >
          <Clock aria-hidden />
          Schedule
        </Button>
      </div>
    </form>
  )
}

export const messageOf = (form: RefObject<HTMLFormElement | null>) =>
  form.current?.querySelector('textarea')

/** Shows a field with its whole form. When that is taller than the window, with
 * the button of the form if there is room. */
export function showField(field: Element) {
  const form = field.closest('form')
  for (const part of [form, form?.querySelector('[type=submit]'), field])
    part?.scrollIntoView({ block: 'nearest' })
  // The note above the form matters more than that button, but not more than the
  // first line of the field.
  const note = form?.parentElement?.querySelector(`#${olderUnreadId}`)
  if (!note) return
  const { top } = field.getBoundingClientRect()
  if (top + 48 - note.getBoundingClientRect().top <= window.innerHeight)
    note.scrollIntoView({ block: 'nearest' })
}

/** Shows the form of an email that is on the page, and starts its message. */
export function goToComposer(form: RefObject<HTMLFormElement | null>) {
  const message = messageOf(form)
  if (!message) return
  message.focus({ preventScroll: true })
  showField(message)
  // Long emails above it only get their "Show all" once they are laid out, and
  // push it down.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (document.activeElement === message) showField(message)
    }),
  )
}
