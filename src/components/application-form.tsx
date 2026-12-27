import { useRouter } from '@tanstack/react-router'
import {
  Field,
  FormError,
  NativeSelectField,
  SubmitButton,
  TextareaField,
  useForm,
} from '#/components/form.tsx'
import {
  TRAP_FIELD,
  answersSchema,
  applicationSchema,
  resumeTypes,
} from '#/lib/application.ts'
import type { FormSettings, Question } from '#/lib/application.ts'
import { addSolution } from '#/lib/captcha.ts'
import { submitApplication } from '#/lib/functions/careers.ts'
import type { JobStatus } from '#/lib/jobs.ts'

export const acceptedFiles = [
  ...Object.keys(resumeTypes).map((extension) => `.${extension}`),
  ...Object.values(resumeTypes),
].join(',')

/** Hidden from people and screen readers. Bots fill it in. */
export function SpamTrap() {
  return (
    <div aria-hidden className="absolute -left-[9999px]">
      <label>
        Leave this empty
        <input name={TRAP_FIELD} tabIndex={-1} autoComplete="off" />
      </label>
    </div>
  )
}

export function ApplicationForm({
  job,
  questions,
  organization,
  openedAt,
  captcha,
  source,
  onApplied,
}: {
  job: FormSettings & { id: string; status: JobStatus }
  questions: Question[]
  organization: { name: string; privacyPolicyUrl: string | null }
  openedAt: number
  captcha: boolean
  source: 'careers_page' | 'embed'
  onApplied: () => Promise<void>
}) {
  const router = useRouter()
  const { form, errors, formError, pending } = useForm(
    applicationSchema(job).and(answersSchema(questions)),
    async (_, raw) => {
      const { pathname } = router.latestLocation
      raw.set('jobId', job.id)
      raw.set('openedAt', String(openedAt))
      raw.set('source', source)
      if (captcha) await addSolution(raw)
      await submitApplication({ data: raw })
      // Not when the visitor has gone on to another page.
      if (router.latestLocation.pathname === pathname) await onApplied()
    },
  )
  const open = job.status === 'open'

  /** The props that depend on whether a field has to be filled in. */
  const field = (name: string, label: string, required: boolean) => ({
    name,
    label: required ? label : `${label} (optional)`,
    required,
    error: errors[name],
  })

  return (
    <form {...form} className="grid gap-5">
      <Field
        {...field('fullName', 'Full name', true)}
        autoComplete="name"
        maxLength={120}
      />
      <Field
        {...field('email', 'Email', true)}
        type="email"
        autoComplete="email"
      />
      {job.phoneField !== 'hidden' && (
        <Field
          {...field('phone', 'Phone', job.phoneField === 'required')}
          type="tel"
          autoComplete="tel"
        />
      )}
      {job.linkedinField !== 'hidden' && (
        <Field
          {...field(
            'linkedinUrl',
            'LinkedIn URL',
            job.linkedinField === 'required',
          )}
          inputMode="url"
          autoCapitalize="none"
          placeholder="linkedin.com/in/your-name"
        />
      )}
      {job.resumeField !== 'hidden' && (
        <Field
          {...field('resume', 'Resume', job.resumeField === 'required')}
          type="file"
          accept={acceptedFiles}
          className="py-[7px]"
          hint="PDF, DOC or DOCX, up to 10 MB."
        />
      )}
      {job.coverLetterField !== 'hidden' && (
        <TextareaField
          {...field(
            'coverLetter',
            'Cover letter',
            job.coverLetterField === 'required',
          )}
          className="min-h-32"
        />
      )}
      {questions.map(({ id, label, type, options, required }) => {
        const props = field(id, label, required)
        if (type === 'long_text')
          return <TextareaField key={id} {...props} className="min-h-24" />
        if (type === 'short_text') return <Field key={id} {...props} />
        if (type === 'url') {
          return (
            <Field key={id} {...props} inputMode="url" autoCapitalize="none" />
          )
        }
        return (
          <NativeSelectField key={id} {...props} defaultValue="">
            <option value="">Choose…</option>
            {(type === 'yes_no' ? ['Yes', 'No'] : options).map((option) => (
              // Without a value, the browser would merge double spaces.
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </NativeSelectField>
        )
      })}

      <SpamTrap />

      <div className="grid gap-2">
        <label className="flex items-start gap-3 text-[15px] leading-[1.45]">
          <input
            type="checkbox"
            name="consent"
            required
            aria-invalid={errors.consent ? true : undefined}
            aria-describedby={errors.consent ? 'consent-message' : undefined}
            className="mt-px size-5 shrink-0 accent-primary"
          />
          <span>
            I agree that {organization.name} stores and uses the details in this
            form to handle my application.
            {organization.privacyPolicyUrl && (
              <>
                {' '}
                Read the{' '}
                <a
                  href={organization.privacyPolicyUrl}
                  target="_blank"
                  rel="noopener"
                  className="font-semibold underline underline-offset-2"
                >
                  privacy policy
                </a>
                .
              </>
            )}
          </span>
        </label>
        {errors.consent && (
          <p
            id="consent-message"
            className="text-[15px] leading-[1.45] font-semibold text-destructive"
          >
            {errors.consent}
          </p>
        )}
      </div>

      <FormError>{formError}</FormError>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pending={pending || !open}>
          {pending ? 'Sending…' : 'Send application'}
        </SubmitButton>
        {!open && (
          <p className="text-[15px] text-muted-foreground">
            Candidates can apply while the job is open.
          </p>
        )}
      </div>
    </form>
  )
}
