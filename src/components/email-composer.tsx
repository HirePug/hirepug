import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useHydrated } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import type { RefObject } from 'react'
import { toast } from 'sonner'
import { useRefusalToast } from '#/components/actions.tsx'
import {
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
import { emailsLeftText, isOverLimit } from '#/lib/email-limit.ts'
import {
  emailSchema,
  fillTemplate,
  firstName,
  replySubject,
  senderRefused,
} from '#/lib/email-templates.ts'
import {
  applicationQuery,
  sendCandidateEmail,
} from '#/lib/functions/applications.ts'
import type { ApplicationDetails } from '#/lib/functions/applications.ts'
import { templatesQuery } from '#/lib/functions/emails.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'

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
        hint="Type [ here or in the subject to add a detail, such as the first name. HirePug fills it in for each person when the email is sent."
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
  const orRefused = useRefusalToast()
  const { data } = useQuery(templatesQuery)
  const [templateId, setTemplateId] = useState('')
  // An email that arrives while someone writes does not change it.
  const [subject] = useState(() => replySubject(emails[0]?.subject ?? ''))
  const hydrated = useHydrated()
  // The viewer is the first one.
  const [chosen, setChosen] = useState(senders[0])
  const listed = senders.find((person) => person.id === chosen?.id)
  // Someone else took them off the job. They stay chosen until the person who
  // writes chooses someone else.
  const gone = listed ? undefined : chosen
  const from = listed ?? chosen
  const leftText = (left: ApplicationDetails['emailsLeft'] | undefined) =>
    left ? emailsLeftText(left) : ''
  const left = leftText(emailsLeft)
  const [shownLeft, setShownLeft] = useState(left)
  // What was left when the limit refused an email.
  const [refusedAt, setRefusedAt] = useState('')
  const refusal = (name: string) =>
    senderRefused.replace('This person', () => name)
  const { form, errors, clearErrors, formError, pending } = useForm(
    emailSchema,
    async (text) => {
      try {
        await orRefused(
          sendCandidateEmail({
            data: { applicationId: id, sendAs: chosen?.id, ...text },
          }),
        )
      } catch (error) {
        // The page has loaded this by now, but may not show it yet.
        const { queryKey } = applicationQuery(id)
        setRefusedAt(leftText(queryClient.getQueryData(queryKey)?.emailsLeft))
        if (!from || errorMessage(error) !== senderRefused) throw error
        // First, so that the list is up to date when the form says so.
        await queryClient.invalidateQueries({ queryKey: jobsKey })
        throw new Error(refusal(from.name))
      }
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.success('Email queued')
      onSent()
    },
  )
  const overLimit = isOverLimit(formError ?? '')
  // The refusal is about a number that has changed since.
  if (left !== shownLeft) {
    setShownLeft(left)
    if (overLimit && left !== refusedAt) clearErrors()
  }
  useEffect(() => {
    // Someone can be in another field or tab by now.
    if (afterSending && document.activeElement?.contains(element.current))
      messageOf(element)?.focus({ preventScroll: true })
  }, [afterSending, element])

  function choose(nextId: string) {
    setTemplateId(nextId)
    clearErrors()
    const template = data?.templates.find((row) => row.id === nextId)
    const fill = (text = '') =>
      fillTemplate(text, {
        candidate_first_name: firstName(candidate.fullName),
        candidate_full_name: candidate.fullName,
        job_title: job.title,
        company_name: company,
      })
    // Not as the default values: the page asks before it drops what differs
    // from those.
    const texts = {
      subject: fill(template?.subject) || subject,
      body: fill(template?.body),
    }
    for (const [name, text] of Object.entries(texts)) {
      const field = element.current?.elements.namedItem(name)
      if (
        field instanceof HTMLInputElement ||
        field instanceof HTMLTextAreaElement
      )
        field.value = text
    }
  }

  return (
    <form
      {...form}
      ref={element}
      aria-label="New email"
      className="grid scroll-m-3 gap-4 rounded-2xl border p-3"
    >
      <p className="text-[15px] wrap-anywhere text-muted-foreground">
        To {candidate.email}.{' '}
        {receivesAnswers
          ? 'Answers appear here.'
          : from && from.id !== viewerId
            ? `Answers go to ${from.name}'s inbox.`
            : 'Answers go to your own inbox.'}
      </p>
      <EmailNotSetUp />
      <NativeSelectField
        label="From"
        name="sendAs"
        value={from?.id}
        // A choice from before the page is ready would not count.
        disabled={pending || !hydrated}
        aria-invalid={gone && true}
        // Not twice: the form can say it too, beside its button.
        error={
          gone && formError !== refusal(gone.name)
            ? refusal(gone.name)
            : undefined
        }
        onChange={(event) => {
          setChosen(senders.find((person) => person.id === event.target.value))
          clearErrors()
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
      <NativeSelectField
        label="Template"
        name="template"
        hint="Choosing a template replaces the text below."
        value={templateId}
        disabled={pending}
        onChange={(event) => choose(event.target.value)}
      >
        <option value="">None</option>
        {data?.templates.map((row) => (
          <option key={row.id} value={row.id}>
            {row.name}
          </option>
        ))}
      </NativeSelectField>
      {/* What is typed while it is sent would be lost. */}
      <EmailFields
        subject={subject}
        signature={from?.signature}
        errors={errors}
        readOnly={pending}
      />
      {left && !overLimit && (
        <p className="text-[15px] leading-normal text-muted-foreground">
          {left}
        </p>
      )}
      <FormError>{formError}</FormError>
      <SubmitButton pending={pending} size="sm" className="justify-self-start">
        Send
      </SubmitButton>
    </form>
  )
}

const messageOf = (form: RefObject<HTMLFormElement | null>) =>
  form.current?.querySelector('textarea')

/** Shows the form of an email that is on the page, and starts its message. */
export function goToComposer(form: RefObject<HTMLFormElement | null>) {
  form.current?.scrollIntoView({ block: 'nearest' })
  messageOf(form)?.focus()
}
