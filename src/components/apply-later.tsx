import { useHydrated } from '@tanstack/react-router'
import { useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { SpamTrap } from '#/components/application-form.tsx'
import { Field, FormError, SubmitButton, useForm } from '#/components/form.tsx'
import { Button } from '#/components/ui/button.tsx'
import { jobLinkSchema } from '#/lib/application.ts'
import { addSolution } from '#/lib/captcha.ts'
import { linkNotSent } from '#/lib/careers.ts'
import { emailJobLink } from '#/lib/functions/careers.ts'

/** A button that emails visitors the link to a job, for when they have no time
 * to apply now. */
export function ApplyLater({
  jobId,
  openedAt,
  captcha,
  pageUrl,
  children,
}: {
  jobId: string
  openedAt: number
  captcha: boolean
  /** The job's public page, when this is not on it but in the widget. */
  pageUrl?: string
  /** Shown before the button. */
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [sentTo, setSentTo] = useState<{ email: string; height?: number }>()
  const box = useRef<HTMLFormElement>(null)
  const id = useId()
  const hydrated = useHydrated()
  const { form, errors, formError, clearErrors, pending } = useForm(
    jobLinkSchema,
    async ({ email }, raw) => {
      raw.set('jobId', jobId)
      raw.set('openedAt', String(openedAt))
      if (captcha) await addSolution(raw)
      await emailJobLink({ data: raw })
      setOpen(false)
      setSentTo({ email, height: box.current?.offsetHeight })
    },
  )

  return (
    <>
      <div className="mt-2 flex flex-wrap gap-3">
        {children}
        <Button
          variant="outline"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          // While sending, the form stays to show how that ends.
          disabled={pending || !hydrated}
          onClick={(event) => {
            clearErrors()
            setSentTo(undefined)
            setOpen(!open)
            // Safari does not give it to a button that is clicked.
            if (open) event.currentTarget.focus()
          }}
        >
          Email me this link
        </Button>
      </div>
      {open && (
        <form
          {...form}
          ref={box}
          id={id}
          className="grid w-full max-w-lg gap-4 rounded-2xl border border-border p-5"
        >
          <Field
            label="Email address"
            name="email"
            type="email"
            autoComplete="email"
            autoFocus
            required
            error={errors.email}
            hint="We send one email with the link to this job, and do not keep your address."
          />
          <SpamTrap />
          <FormError>
            {pageUrl && formError === linkNotSent ? (
              <>
                We could not send the email. Try again later, or{' '}
                <a
                  href={pageUrl}
                  target="_blank"
                  rel="noopener"
                  className="text-(--link-text) underline underline-offset-2"
                >
                  open this job's page
                </a>{' '}
                and copy its address.
              </>
            ) : (
              formError
            )}
          </FormError>
          <SubmitButton pending={pending} className="justify-self-start">
            {pending ? 'Sending…' : 'Send link'}
          </SubmitButton>
        </form>
      )}
      {/* Always there, or screen readers do not announce the text. */}
      <div role="status" className="w-full max-w-lg empty:absolute">
        {sentTo && (
          <p
            ref={takeFocus}
            tabIndex={-1}
            // As high as the form was, so that nothing below it moves.
            style={{ minHeight: sentTo.height }}
            className="flex items-center rounded-2xl border border-border p-5 text-[17px] font-semibold wrap-anywhere outline-none"
          >
            We sent the link to {sentTo.email}. Check your inbox.
          </p>
        )}
      </div>
    </>
  )
}

/** The button that had the focus is gone. Not when the visitor has gone on to the
 * application form, or to the website around the widget. */
function takeFocus(element: HTMLElement | null) {
  if (
    document.activeElement === document.body &&
    (window.parent === window || document.hasFocus())
  ) {
    element?.focus({ preventScroll: true })
  }
}
