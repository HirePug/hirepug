import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { RefObject } from 'react'
import { toast } from 'sonner'
import { useRefusalToast } from '#/components/actions.tsx'
import {
  FieldShell,
  FormError,
  NativeSelectField,
  SubmitButton,
  useForm,
} from '#/components/form.tsx'
import {
  PlaceholderInput,
  PlaceholderTextarea,
} from '#/components/placeholder-picker.tsx'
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
import { emailSchema, fillTemplate, firstName } from '#/lib/email-templates.ts'
import { sendCandidateEmail } from '#/lib/functions/applications.ts'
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

/** The fields of an email. Use a new `key` to start from another text. */
export function EmailFields({
  subject,
  body,
  errors,
}: {
  subject?: string
  body?: string
  errors: Record<string, string | undefined>
}) {
  return (
    <>
      <FieldShell label="Subject" name="subject" error={errors.subject}>
        {(props) => (
          <PlaceholderInput
            {...props}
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
            className="min-h-48"
            defaultValue={body}
          />
        )}
      </FieldShell>
    </>
  )
}

export function EmailDialog({
  application: { id, candidate, job, company, receivesAnswers },
  returnFocus,
  onClose,
}: {
  application: ApplicationDetails
  /** The button that opens it. */
  returnFocus: RefObject<HTMLElement | null>
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const orRefused = useRefusalToast()
  const { data } = useQuery(templatesQuery)
  const [templateId, setTemplateId] = useState('')
  const template = data?.templates.find((row) => row.id === templateId)
  const fill = (text = '') =>
    fillTemplate(text, {
      candidate_first_name: firstName(candidate.fullName),
      candidate_full_name: candidate.fullName,
      job_title: job.title,
      company_name: company,
    })
  const { form, errors, formError, pending } = useForm(
    emailSchema,
    async (text) => {
      await orRefused(
        sendCandidateEmail({ data: { applicationId: id, ...text } }),
      )
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.success('Email queued')
      onClose()
    },
  )
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        className="max-h-[90svh] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>Email {candidate.fullName}</DialogTitle>
          <DialogDescription>
            To {candidate.email}.{' '}
            {receivesAnswers
              ? 'Answers appear in HirePug, under Emails.'
              : 'Answers go to your own inbox.'}
          </DialogDescription>
        </DialogHeader>
        <EmailNotSetUp />
        <form {...form} className="grid gap-4">
          <NativeSelectField
            label="Template"
            name="template"
            hint="Choosing a template replaces the text below."
            value={templateId}
            onChange={(event) => setTemplateId(event.target.value)}
          >
            <option value="">None</option>
            {data?.templates.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </NativeSelectField>
          <EmailFields
            key={templateId}
            subject={fill(template?.subject)}
            body={fill(template?.body)}
            errors={errors}
          />
          <FormError>{formError}</FormError>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <SubmitButton pending={pending}>Send email</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
