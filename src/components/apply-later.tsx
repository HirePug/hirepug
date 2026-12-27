import { useHydrated } from '@tanstack/react-router'
import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { SpamTrap } from '#/components/application-form.tsx'
import { Field, FormError, SubmitButton, useForm } from '#/components/form.tsx'
import { Button } from '#/components/ui/button.tsx'
import { jobLinkSchema } from '#/lib/application.ts'
import { emailJobLink } from '#/lib/functions/careers.ts'

/** A button that emails visitors the link to a job, for when they have no time
 * to apply now. */
export function ApplyLater({
  jobId,
  openedAt,
  children,
}: {
  jobId: string
  openedAt: number
  /** Shown before the button. */
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [sentTo, setSentTo] = useState<string>()
  const id = useId()
  const hydrated = useHydrated()
  const { form, errors, formError, clearErrors, pending } = useForm(
    jobLinkSchema,
    async ({ email }, raw) => {
      raw.set('jobId', jobId)
      raw.set('openedAt', String(openedAt))
      await emailJobLink({ data: raw })
      setOpen(false)
      setSentTo(email)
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
          <FormError>{formError}</FormError>
          <SubmitButton pending={pending} className="justify-self-start">
            {pending ? 'Sending…' : 'Send link'}
          </SubmitButton>
        </form>
      )}
      {sentTo && (
        <p
          ref={takeFocus}
          tabIndex={-1}
          className="text-[17px] font-semibold wrap-anywhere outline-none"
        >
          We sent the link to {sentTo}. Check your inbox.
        </p>
      )}
    </>
  )
}

/** Makes screen readers read it out. Not when the visitor has gone on to the
 * application form, or to the website around the widget. */
function takeFocus(element: HTMLElement | null) {
  if (
    document.activeElement === document.body &&
    (window.parent === window || document.hasFocus())
  ) {
    element?.focus({ preventScroll: true })
  }
}
