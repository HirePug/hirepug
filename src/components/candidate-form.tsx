import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { toast } from 'sonner'
import type { z } from 'zod'
import { sayNotSaved, useRefusalToast } from '#/components/actions.tsx'
import {
  BirthDateField,
  acceptedFiles,
} from '#/components/application-form.tsx'
import {
  Field,
  FormError,
  ManagedSelectField,
  SubmitButton,
  TextareaField,
  errorMessage,
  useForm,
} from '#/components/form.tsx'
import { TextOrLink } from '#/components/page.tsx'
import { formatDate } from '#/components/time.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Dialog,
  DialogBottom,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog.tsx'
import {
  ADDED_BY_TEAM,
  addCandidateSchema,
  candidateSchema,
} from '#/lib/application.ts'
import {
  addCandidate,
  candidateQuery,
  updateCandidate,
} from '#/lib/functions/applications.ts'
import type { ApplicationDetails } from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { sourcesQuery } from '#/lib/functions/sources.ts'
import { detailsRefused, isRefusal, keysOf, roleRefused } from '#/lib/jobs.ts'
import { whyNotLoaded } from '#/lib/page-organization.ts'

type Details = z.output<typeof candidateSchema>

export function CandidateFields({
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
        <Field label="Pronouns (optional)" {...field('pronouns')} />
        <BirthDateField
          label="Date of birth (optional)"
          {...field('birthDate')}
        />
        <Field label="Location (optional)" {...field('location')} />
        <div className="sm:col-span-2">
          <TextareaField
            label="Address (optional)"
            {...field('address')}
            // The browser shows only the line with the cursor.
            onKeyUp={({ key, currentTarget }) => {
              if (key === 'Tab')
                currentTarget.scrollIntoView({ block: 'nearest' })
            }}
          />
        </div>
        <Field label="LinkedIn URL (optional)" {...field('linkedinUrl')} />
        <Field label="GitHub URL (optional)" {...field('githubUrl')} />
        <Field label="X URL (optional)" {...field('xUrl')} />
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
  const orRefused = useRefusalToast()
  const navigate = useNavigate()
  const { data: sources, error: loadError } = useQuery(sourcesQuery)
  const formRef = useRef<HTMLFormElement>(null)
  const { form, errors, formError, pending } = useForm(
    addCandidateSchema,
    async (_, raw, isOpen) => {
      raw.set('jobId', jobId)
      const reload = () => queryClient.invalidateQueries({ queryKey: jobsKey })
      const { id, keptDetails } = await orRefused(
        addCandidate({ data: raw }),
      ).catch((error) => {
        // The source may be gone. The message does not wait for the new list.
        void reload()
        throw error
      })
      await reload()
      toast.success(
        keptDetails
          ? 'Candidate added. Your team already had details for this person, and those were kept.'
          : 'Candidate added',
      )
      const open = isOpen()
      // Without its form, this dialog is closed. Another can be open by now.
      if (formRef.current) onClose()
      if (!open) return
      await navigate({
        to: '/dashboard/applications/$applicationId',
        params: { applicationId: id },
      })
    },
    (message, { fullName }) =>
      sayNotSaved(`${fullName} was not added.`, message),
  )
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[90svh] scroll-pb-36 overflow-y-auto pb-0"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>Add candidate</DialogTitle>
        </DialogHeader>
        <form {...form} ref={formRef} className="grid gap-4">
          <CandidateFields errors={errors} />
          <Field
            label="Resume (optional)"
            name="resume"
            type="file"
            accept={acceptedFiles}
            hint="PDF, DOC or DOCX, up to 10 MB."
            error={errors.resume}
          />
          <ManagedSelectField
            label="Source"
            name="sourceId"
            noun="source"
            none={ADDED_BY_TEAM}
            // The others are for people who applied there themselves.
            items={sources?.filter(
              (source) => !source.system && !source.archived,
            )}
            failed={whyNotLoaded(
              loadError,
              `The sources could not be loaded. You can still choose "${ADDED_BY_TEAM}".`,
            )}
            hint="The candidate does not get an email."
            error={errors.sourceId}
          />
          <DialogBottom>
            <FormError>{formError}</FormError>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
              <SubmitButton pending={pending}>Add candidate</SubmitButton>
            </DialogFooter>
          </DialogBottom>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Undefined: it worked, it failed, or there was none. */
export type DetailsSave = 'saving' | 'refused' | undefined

export function EditCandidateDialog({
  candidate,
  save,
  onSave,
  returnFocus,
  onClose,
}: {
  candidate: Details & { id: string; canEdit: boolean; canTag: boolean }
  /** How the last save stands. Kept by the page, because this dialog can be
   * closed and opened again before the answer. */
  save: DetailsSave
  onSave: (save: DetailsSave) => void
  /** The button that opened it. Gets the focus afterwards. */
  returnFocus: RefObject<HTMLElement | null>
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const orRefused = useRefusalToast()
  const formRef = useRef<HTMLFormElement>(null)
  const { form, errors, formError, pending } = useForm(
    candidateSchema,
    async (data, raw) => {
      raw.set('candidateId', candidate.id)
      onSave('saving')
      try {
        await orRefused(updateCandidate({ data: raw }))
      } catch (error) {
        onSave(isRefusal(errorMessage(error)) ? 'refused' : undefined)
        throw error
      }
      // Now, because loading them again can fail, and the title of an
      // application that someone goes back to comes from what is remembered.
      queryClient.setQueryData(
        candidateQuery(candidate.id).queryKey,
        (found) => found && { ...found, ...data },
      )
      queryClient.setQueriesData<ApplicationDetails>(
        { queryKey: [...jobsKey, 'application'] },
        (found) =>
          found?.candidate.id === candidate.id
            ? { ...found, candidate: { ...found.candidate, ...data } }
            : found,
      )
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      onSave(undefined)
      toast.success('Details saved')
      // Without its form, this dialog is closed. Another can be open by now.
      if (formRef.current) onClose()
    },
    (message) =>
      sayNotSaved(
        `The details of ${candidate.fullName} were not saved.`,
        message,
      ),
  )
  const saving = pending || save === 'saving'
  // A field that starts with a value does not follow a new `defaultValue`, and
  // saving would put the old one back. What someone typed stays.
  const shown = useRef(candidate)
  useLayoutEffect(() => {
    for (const name of keysOf(candidateSchema.shape)) {
      const field = formRef.current?.elements.namedItem(name)
      if (
        (field instanceof HTMLInputElement ||
          field instanceof HTMLTextAreaElement) &&
        // Of a half-typed date, the value is empty.
        !field.validity.badInput &&
        field.value === (shown.current[name] ?? '')
      )
        field.value = candidate[name] ?? ''
    }
    shown.current = candidate
  }, [candidate])
  const { canEdit, canTag } = candidate
  const told = save === 'refused'
  useEffect(() => {
    // The result of a save that is on its way says more than this.
    if (canEdit || saving) return
    if (!told) toast.error(canTag ? detailsRefused : roleRefused)
    onClose()
  }, [canEdit, canTag, saving, told, onClose])
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[90svh] scroll-pb-36 overflow-y-auto pb-0"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>Edit details</DialogTitle>
        </DialogHeader>
        <form {...form} ref={formRef} className="grid gap-4">
          <CandidateFields candidate={candidate} errors={errors} />
          <DialogBottom>
            <FormError>{formError}</FormError>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
              <SubmitButton pending={saving}>Save</SubmitButton>
            </DialogFooter>
          </DialogBottom>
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
  const { email, birthDate, address } = candidate
  const { linkedinUrl, githubUrl, xUrl, websiteUrl } = candidate
  const rows = [
    [
      'Email',
      <a
        key="email"
        href={`mailto:${email}`}
        // Some people's email opens in the browser. This page then stays open.
        target="_blank"
        rel="noopener noreferrer"
        className="font-semibold break-all text-link underline underline-offset-2"
      >
        {email}
      </a>,
    ],
    ['Phone', candidate.phone],
    ['Pronouns', candidate.pronouns],
    // A day, not a moment: the same in every time zone.
    ['Date of birth', birthDate && formatDate(new Date(birthDate), 'UTC')],
    ['Location', candidate.location],
    [
      'Address',
      address && (
        <span key="address" className="whitespace-pre-line">
          {address}
        </span>
      ),
    ],
    ['LinkedIn', linkedinUrl && link(linkedinUrl)],
    ['GitHub', githubUrl && link(githubUrl)],
    ['X', xUrl && link(xUrl)],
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
