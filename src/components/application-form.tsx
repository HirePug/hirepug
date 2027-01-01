import { useHydrated, useRouter } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { takeRestOfClick } from '#/components/click-beside.ts'
import {
  Field,
  FormError,
  NativeSelectField,
  SubmitButton,
  TextareaField,
  useForm,
  useIsOpen,
} from '#/components/form.tsx'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#/components/ui/alert-dialog.tsx'
import {
  FIRST_BIRTH_DATE,
  TRAP_FIELD,
  answersSchema,
  applicationSchema,
  resumeTypes,
  today,
} from '#/lib/application.ts'
import type { Question } from '#/lib/application.ts'
import { addSolution } from '#/lib/captcha.ts'
import { tellWebsite } from '#/lib/careers.ts'
import { submitApplication } from '#/lib/functions/careers.ts'
import type { FormField, FormSettings, JobStatus } from '#/lib/jobs.ts'
import type { RetentionConsent } from '#/lib/schemas.ts'

export const acceptedFiles = [
  ...Object.keys(resumeTypes).map((extension) => `.${extension}`),
  ...Object.values(resumeTypes),
].join(',')

export function BirthDateField(props: ComponentProps<typeof Field>) {
  // The server can be a day ahead or behind.
  const hydrated = useHydrated()
  return (
    <Field
      {...props}
      type="date"
      min={FIRST_BIRTH_DATE}
      max={hydrated ? today() : undefined}
    />
  )
}

const links = [
  {
    name: 'linkedinUrl',
    label: 'LinkedIn URL',
    placeholder: 'linkedin.com/in/your-name',
  },
  {
    name: 'githubUrl',
    label: 'GitHub URL',
    placeholder: 'github.com/your-name',
  },
  { name: 'xUrl', label: 'X URL', placeholder: 'x.com/your-name' },
  { name: 'websiteUrl', label: 'Website', placeholder: undefined },
] as const

function ConsentField({
  name,
  error,
  required,
  children,
}: {
  name: string
  error?: string
  required: boolean
  children: ReactNode
}) {
  return (
    <div className="grid gap-2">
      <label className="flex items-start gap-3 text-[15px] leading-[1.45]">
        <input
          type="checkbox"
          name={name}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${name}-message` : undefined}
          className="mt-px size-5 shrink-0 accent-primary disabled:opacity-50"
        />
        <span className="min-w-0 wrap-anywhere">{children}</span>
      </label>
      {error && (
        <p
          id={`${name}-message`}
          className="text-[15px] leading-[1.45] font-semibold text-destructive"
        >
          {error}
        </p>
      )}
    </div>
  )
}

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

/** The second click of a double click on "Leave" would land on the page that is
 * there by then. */
const ignoreDoubleClick = () =>
  window.addEventListener('pointerdown', takeRestOfClick, {
    capture: true,
    signal: AbortSignal.timeout(400),
  })

/** The height that the question before leaving needs, with some room. */
const QUESTION_HEIGHT = 280

/**
 * Where the middle of the question goes in the widget, whose frame can be much
 * taller than the window. When too little of the frame is in view, the website
 * scrolls to a place right beside that part.
 */
async function findMiddle() {
  const seen = await new Promise<DOMRectReadOnly | undefined>((resolve) => {
    const observer = new IntersectionObserver(([entry]) => {
      observer.disconnect()
      resolve(entry?.intersectionRect)
    })
    observer.observe(document.documentElement)
    // Browsers do not observe a frame that is out of view.
    setTimeout(resolve, 200)
  })
  const { top, bottom, height } = seen ?? new DOMRect()
  if (height >= QUESTION_HEIGHT) return top + height / 2
  const start = top > 0 ? Math.max(0, top - QUESTION_HEIGHT) : bottom + 1
  tellWebsite({ show: start })
  return start + QUESTION_HEIGHT / 2
}

export function ApplicationForm({
  job,
  questions,
  retentionConsent,
  organization,
  openedAt,
  captcha,
  source,
  onApplied,
}: {
  job: { id: string; status: JobStatus; formFields: FormSettings }
  questions: Question[]
  retentionConsent: RetentionConsent
  organization: { name: string; privacyPolicyUrl: string | null }
  openedAt: number
  captcha: boolean
  source: 'careers_page' | 'embed'
  onApplied: () => Promise<void>
}) {
  const router = useRouter()
  const isOpen = useIsOpen()
  /** The last question before leaving. It stays while the dialog fades out. */
  const [question, setQuestion] = useState<{
    leave: () => void
    /** In pixels, only in the widget. */
    middle?: number
  }>()
  const [asking, setAsking] = useState(false)
  /** Ends when the browser has gone back or forward. */
  const travel = useRef<Promise<unknown>>(undefined)
  const buttonRow = useRef<HTMLDivElement>(null)
  const errorLine = useRef<HTMLParagraphElement>(null)
  /** What had the focus when the form was sent. */
  const pressed = useRef<Element>(null)
  /** What had the focus when the question came. Undefined when nobody was asked
   * since the form was sent, or when they chose to leave. */
  const askedFrom = useRef<Element | null>(undefined)
  const { form, errors, formError, pending } = useForm(
    applicationSchema(job.formFields, retentionConsent.required).and(
      answersSchema(questions),
    ),
    async (_, raw) => {
      const { pathname } = router.latestLocation
      setAsking(false)
      askedFrom.current = undefined
      raw.set('jobId', job.id)
      raw.set('openedAt', String(openedAt))
      raw.set('source', source)
      if (captcha) await addSolution(raw)
      await submitApplication({ data: raw })
      await travel.current
      // Not when the visitor has gone on to another page.
      if (router.latestLocation.pathname !== pathname) return
      setAsking(false)
      await onApplied()
    },
  )
  const open = pending && asking

  useEffect(() => {
    if (!pending) return
    const { history } = router
    const { pathname } = history.location
    const startTravel = () => {
      travel.current = new Promise((resolve) =>
        window.addEventListener('popstate', resolve, { once: true }),
      )
    }
    const ask = async (leave: () => void) => {
      askedFrom.current = document.activeElement
      const middle = source === 'embed' ? await findMiddle() : undefined
      setQuestion({ leave, middle })
      setAsking(true)
    }
    // Not useBlocker: it keeps the other page's address while the question is
    // open, and does not tell how far back that page is.
    return history.block({
      enableBeforeUnload: true,
      blockerFn: ({ currentLocation, nextLocation, action }) => {
        if (
          currentLocation.pathname !== pathname ||
          nextLocation.pathname === pathname
        )
          return false
        if (action === 'PUSH') {
          const { href, state } = nextLocation
          void ask(() => history.push(href, state, { ignoreBlocker: true }))
          return true
        }
        const steps =
          nextLocation.state.__TSR_index - currentLocation.state.__TSR_index
        // The router now goes back to this page's address by itself.
        startTravel()
        void ask(() => {
          startTravel()
          history.go(steps, { ignoreBlocker: true })
        })
        return true
      },
    })
  }, [pending, router, source])

  /** To the button's row if the place is locked, gone or nowhere. Not when the
   * visitor has moved the focus by now, also to the website around the widget. */
  function giveFocus(place: Element | null | undefined) {
    const row = buttonRow.current
    const now = document.activeElement
    if (
      !row ||
      !(now?.contains(row) || now === askedFrom.current) ||
      (window.parent !== window && !document.hasFocus())
    )
      return
    const target =
      place instanceof HTMLElement &&
      place.isConnected &&
      !place.matches('body, :disabled')
        ? place
        : row
    if (target === row) row.tabIndex = -1
    target.focus({ preventScroll: true })
  }

  /** The field or link that has the focus can be far from the error. The website
   * around the widget only moves for someone who was asked and stayed. */
  function showError() {
    if (!formError || !isOpen(buttonRow.current)) return
    if (window.parent === window)
      buttonRow.current?.scrollIntoView({ block: 'nearest' })
    // The error last: it is above the button, and has to be in view.
    else if (askedFrom.current !== undefined)
      for (const { current } of [buttonRow, errorLine])
        if (current) tellWebsite({ show: current.getBoundingClientRect().top })
  }

  // The browser takes the focus away from a locked field, but only after this.
  // SubmitButton does the same for itself.
  useLayoutEffect(() => {
    if (pending) {
      pressed.current = document.activeElement
      return
    }
    // While the question is open, `closed` does this.
    const stayed = askedFrom.current !== undefined && !asking
    if (stayed || pressed.current?.matches('input, select, textarea'))
      giveFocus(pressed.current)
    if (!asking) showError()
  }, [pending])

  function closed(event: Event) {
    event.preventDefault()
    giveFocus(pending ? askedFrom.current : pressed.current)
    if (!pending) showError()
  }

  const canApply = job.status === 'open'

  /** The props that depend on whether a field has to be filled in. */
  const field = (name: string, label: string, required: boolean) => ({
    name,
    label: required ? label : `${label} (optional)`,
    required,
    error: errors[name],
  })
  const isShown = (name: FormField) => job.formFields[name] !== 'hidden'
  const standard = (name: FormField, label: string) =>
    field(name, label, job.formFields[name] === 'required')

  return (
    <form {...form}>
      <fieldset
        disabled={pending}
        className="grid min-w-0 gap-5 [&_select]:disabled:opacity-50"
      >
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
        {isShown('phone') && (
          <Field
            {...standard('phone', 'Phone')}
            type="tel"
            autoComplete="tel"
          />
        )}
        {isShown('pronouns') && (
          <Field
            {...standard('pronouns', 'Pronouns')}
            placeholder="For example, she/her"
          />
        )}
        {isShown('birthDate') && (
          <BirthDateField
            {...standard('birthDate', 'Date of birth')}
            autoComplete="bday"
          />
        )}
        {isShown('address') && (
          <TextareaField
            {...standard('address', 'Address')}
            autoComplete="street-address"
          />
        )}
        {links.map(
          ({ name, label, placeholder }) =>
            isShown(name) && (
              <Field
                key={name}
                {...standard(name, label)}
                inputMode="url"
                autoCapitalize="none"
                placeholder={placeholder}
              />
            ),
        )}
        {isShown('resume') && (
          <Field
            {...standard('resume', 'Resume')}
            type="file"
            accept={acceptedFiles}
            className="py-[7px]"
            hint="PDF, DOC or DOCX, up to 10 MB."
          />
        )}
        {isShown('coverLetter') && (
          <TextareaField
            {...standard('coverLetter', 'Cover letter')}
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
              <Field
                key={id}
                {...props}
                inputMode="url"
                autoCapitalize="none"
              />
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

        <ConsentField name="consent" error={errors.consent} required>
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
                className="font-semibold text-(--link-text) underline underline-offset-2"
              >
                privacy policy
              </a>
              .
            </>
          )}
        </ConsentField>
        <ConsentField
          name="retentionConsent"
          error={errors.retentionConsent}
          required={retentionConsent.required}
        >
          {retentionConsent.text}
          {!retentionConsent.required && ' (optional)'}
        </ConsentField>

        <FormError ref={errorLine}>{formError}</FormError>
        <div
          ref={buttonRow}
          className="flex scroll-mt-24 scroll-mb-2 flex-wrap items-center gap-3 justify-self-start rounded-full"
        >
          <SubmitButton pending={pending || !canApply}>
            {pending ? 'Sending…' : 'Send application'}
          </SubmitButton>
          {!canApply && (
            <p className="text-[15px] text-muted-foreground">
              Candidates can apply while the job is open.
            </p>
          )}
        </div>
      </fieldset>
      <AlertDialog open={open} onOpenChange={setAsking}>
        <AlertDialogContent
          style={{ top: question?.middle }}
          onCloseAutoFocus={closed}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              Your application is still being sent
            </AlertDialogTitle>
            <AlertDialogDescription>Leave anyway?</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Stay</AlertDialogCancel>
            {/* It can still be clicked while it fades out. */}
            <AlertDialogAction
              onClick={() => {
                if (!open) return
                ignoreDoubleClick()
                askedFrom.current = undefined
                question?.leave()
              }}
            >
              Leave
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  )
}
