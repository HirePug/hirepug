import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { RefObject } from 'react'
import { toast } from 'sonner'
import { acceptedFiles } from '#/components/application-form.tsx'
import {
  Field,
  FormError,
  NativeSelectField,
  SubmitButton,
  useForm,
} from '#/components/form.tsx'
import { TextOrLink } from '#/components/page.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog.tsx'
import {
  addCandidateSchema,
  applicationSources,
  candidateSchema,
} from '#/lib/application.ts'
import { addCandidate, updateCandidate } from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'

type Details = {
  fullName: string
  email: string
  phone: string | null
  location: string | null
  linkedinUrl: string | null
  websiteUrl: string | null
}

function CandidateFields({
  candidate,
  errors,
}: {
  candidate?: Details
  errors: Record<string, string | undefined>
}) {
  const field = (name: keyof Details) => ({
    name,
    error: errors[name],
    defaultValue: candidate?.[name] ?? '',
    // The browser would suggest the user's own details.
    autoComplete: 'off',
  })
  return (
    <>
      <Field label="Full name" {...field('fullName')} />
      <Field label="Email" type="email" {...field('email')} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Phone (optional)" type="tel" {...field('phone')} />
        <Field label="Location (optional)" {...field('location')} />
        <Field label="LinkedIn URL (optional)" {...field('linkedinUrl')} />
        <Field label="Website (optional)" {...field('websiteUrl')} />
      </div>
    </>
  )
}

export function AddCandidateDialog({
  jobId,
  returnFocus,
  onClose,
}: {
  jobId: string
  /** The button that opened it. Gets the focus afterwards. */
  returnFocus: RefObject<HTMLElement | null>
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { form, errors, formError, pending } = useForm(
    addCandidateSchema,
    async (_, raw) => {
      raw.set('jobId', jobId)
      const applicationId = await addCandidate({ data: raw })
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.success('Candidate added')
      onClose()
      await navigate({
        to: '/dashboard/applications/$applicationId',
        params: { applicationId },
      })
    },
  )
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[90svh] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>Add candidate</DialogTitle>
        </DialogHeader>
        <form {...form} className="grid gap-4">
          <CandidateFields errors={errors} />
          <Field
            label="Resume (optional)"
            name="resume"
            type="file"
            accept={acceptedFiles}
            hint="PDF, DOC or DOCX, up to 10 MB."
            error={errors.resume}
          />
          <NativeSelectField
            label="Source"
            name="source"
            hint="The candidate does not get an email."
          >
            {(['manual', 'referral'] as const).map((source) => (
              <option key={source} value={source}>
                {applicationSources[source]}
              </option>
            ))}
          </NativeSelectField>
          <FormError>{formError}</FormError>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <SubmitButton pending={pending}>Add candidate</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function EditCandidateDialog({
  candidate,
  onClose,
}: {
  candidate: Details & { id: string }
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { form, errors, formError, pending } = useForm(
    candidateSchema,
    async (_, raw) => {
      raw.set('candidateId', candidate.id)
      await updateCandidate({ data: raw })
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.success('Details saved')
      onClose()
    },
  )
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Edit details</DialogTitle>
        </DialogHeader>
        <form {...form} className="grid gap-4">
          <CandidateFields candidate={candidate} errors={errors} />
          <FormError>{formError}</FormError>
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

const link = (url: string) => (
  <TextOrLink text={url} label={url.replace(/^https?:\/\/(www\.)?/, '')} />
)

/** A candidate's details, without the empty ones. */
export function CandidateDetails({ candidate }: { candidate: Details }) {
  const { email, phone, location, linkedinUrl, websiteUrl } = candidate
  const rows = [
    [
      'Email',
      <a
        key="email"
        href={`mailto:${email}`}
        className="font-semibold break-all text-link underline underline-offset-2"
      >
        {email}
      </a>,
    ],
    ['Phone', phone],
    ['Location', location],
    ['LinkedIn', linkedinUrl && link(linkedinUrl)],
    ['Website', websiteUrl && link(websiteUrl)],
  ] as const
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3">
      {rows.map(
        ([label, value]) =>
          value && (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-words">{value}</dd>
            </div>
          ),
      )}
    </dl>
  )
}
