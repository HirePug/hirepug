import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { takeDoubleClick } from '#/components/click-beside.ts'
import {
  EmailAttachments,
  unlessStopped,
  useAttachments,
} from '#/components/email-attachments.tsx'
import { EmailFields, EmailNotSetUp } from '#/components/email-composer.tsx'
import {
  FieldShell,
  FormError,
  SubmitButton,
  TextareaField,
  errorMessage,
  useForm,
  useManagedChoice,
} from '#/components/form.tsx'
import { SearchSelect } from '#/components/search-select.tsx'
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
import { rejectSchema } from '#/lib/application.ts'
import type { Attachment } from '#/lib/application.ts'
import { orWithoutEmail } from '#/lib/email-limit.ts'
import { emailSchema } from '#/lib/email-templates.ts'
import type { ApplicationChange } from '#/lib/functions/applications.ts'
import { signatureQuery, templatesQuery } from '#/lib/functions/emails.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { rejectionReasonsQuery } from '#/lib/functions/rejection-reasons.ts'
import { viewerQuery } from '#/lib/functions/session.ts'
import { isRefusal } from '#/lib/jobs.ts'
import { whyNotLoaded } from '#/lib/page-organization.ts'

const noFiles: Attachment[] = []

/** What the server says about a reason that someone removed. */
const reasonRefused =
  'This reason is no longer in the list. Choose another one.'

export function RejectDialog({
  who,
  canEmail,
  returnFocus,
  otherwiseFocus,
  onReject,
  onClose,
}: {
  /** Such as "Ada" or "3 candidates". */
  who: string
  /** Offers to send them an email too. */
  canEmail: boolean
  /** The button that opens it. */
  returnFocus: RefObject<HTMLElement | null>
  /** Gets the focus when that button is gone or disabled. */
  otherwiseFocus?: RefObject<HTMLElement | null>
  /** Returns once it is saved, and reports that. Fails if it is not: the dialog
   * then says why, and keeps the text. */
  onReject: (change: ApplicationChange) => Promise<void>
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [sending, setSending] = useState(false)
  // The second step, only with an email.
  const [writing, setWriting] = useState(false)
  const title = useRef<HTMLHeadingElement>(null)
  const reason = useRef<HTMLInputElement>(null)
  const { data } = useQuery(templatesQuery)
  const template = data?.templates.find((row) => row.kind === 'rejection')
  // Like the text, those of the template until someone changes them.
  const [files, setFiles] = useState<Attachment[]>()
  const attachments = useAttachments(files ?? template?.files ?? noFiles)
  const { data: signature } = useQuery({
    ...signatureQuery,
    enabled: canEmail,
  })

  function goTo(step: 'reason' | 'email') {
    flushSync(() => {
      setWriting(step === 'email')
      clearErrors()
    })
    title.current?.focus()
    // The steps are not equally tall, so a second click can land beside the
    // dialog, which would close it.
    takeDoubleClick(title.current)
  }
  /** Whether someone removed the reason. Its field then says so. */
  const isGone = (reasonId: string) =>
    reasonId !== '' &&
    queryClient
      .getQueryData(rejectionReasonsQuery.queryKey)
      ?.some((row) => row.id === reasonId && !row.archived) === false

  const { form, errors, clearErrors, formError, pending } = useForm(
    writing ? rejectSchema.extend(emailSchema.shape) : rejectSchema,
    async ({ reasonId, details, ...email }) => {
      if (sending && !writing) {
        if (isGone(reasonId)) reason.current?.focus()
        else goTo('email')
        return
      }
      const change = {
        action: 'reject',
        reasonId,
        details,
        email:
          'subject' in email
            ? { ...emailSchema.parse(email), files: attachments.files }
            : undefined,
      } as const
      try {
        await onReject(change)
      } catch (error) {
        const message = errorMessage(error)
        const reloaded = queryClient.invalidateQueries({ queryKey: jobsKey })
        // The field of the reason needs the new list to say so.
        if (message === reasonRefused) await reloaded
        // The dialog is closed by now, or can go away with the update.
        if (!title.current || isRefusal(message)) toast.error(message)
        else if (message === reasonRefused && isGone(reasonId)) {
          goTo('reason')
          reason.current?.focus()
          return
        }
        if (title.current && attachments.refuse(message)) return
        throw error
      }
      onClose()
    },
  )
  const content = useRef<HTMLDivElement>(null)
  // The error makes the dialog longer, and would push the buttons out of view.
  useEffect(() => {
    if (formError) content.current?.scrollTo(0, content.current.scrollHeight)
  }, [formError])
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        ref={content}
        className="max-h-[90svh] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus.current?.focus()
          if (document.activeElement !== returnFocus.current)
            otherwiseFocus?.current?.focus({ preventScroll: true })
        }}
      >
        <DialogHeader>
          <DialogTitle
            ref={title}
            tabIndex={-1}
            className="pr-8 wrap-anywhere outline-none"
            // From here, the browser would leave the dialog, which it cannot.
            onKeyDown={(event) => {
              if (event.key !== 'Tab' || !event.shiftKey) return
              event.preventDefault()
              const buttons = event.currentTarget
                .closest('[role=dialog]')
                ?.querySelectorAll('button')
              buttons?.[buttons.length - 1]?.focus()
            }}
          >
            {writing ? `Write to ${who}` : `Reject ${who}?`}
          </DialogTitle>
          <DialogDescription>
            {canEmail
              ? 'You can re-qualify them later, but you cannot take back an email.'
              : 'You can re-qualify them later.'}
          </DialogDescription>
        </DialogHeader>
        <form
          {...form}
          onSubmit={
            writing ? unlessStopped(attachments, form.onSubmit) : form.onSubmit
          }
          className="grid grid-cols-1 gap-4"
        >
          {/* Both steps stay in the form, so going back and forth keeps them. */}
          <div hidden={writing} className="grid gap-4">
            <ReasonField ref={reason} error={errors.reasonId} />
            <TextareaField
              label="Details (optional)"
              name="details"
              error={errors.details}
            />
            {canEmail && (
              <label className="flex min-h-11 items-center gap-2.5 font-semibold">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  disabled={!template}
                  checked={sending}
                  onChange={(event) => setSending(event.target.checked)}
                />
                Send rejection email
              </label>
            )}
          </div>
          {canEmail && template && (
            <div hidden={!writing} className="grid grid-cols-1 gap-4">
              <EmailNotSetUp />
              <EmailFields
                subject={template.subject}
                body={template.body}
                signature={signature}
                errors={errors}
              />
              <EmailAttachments
                attachments={attachments}
                disabled={pending}
                onChange={(next) => {
                  setFiles(next)
                  clearErrors()
                }}
              />
            </div>
          )}
          <FormError>{orWithoutEmail(formError, 'reject them')}</FormError>
          <DialogFooter
            // The buttons change in place. The second click of a double click
            // must not reject anyone or close the dialog.
            onClickCapture={(event) => {
              if (event.detail > 1) event.preventDefault()
            }}
          >
            {writing ? (
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => goTo('reason')}
              >
                Back
              </Button>
            ) : (
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
            )}
            <SubmitButton
              pending={pending}
              variant={sending && !writing ? 'default' : 'destructive'}
            >
              {writing
                ? pending
                  ? 'Sending…'
                  : 'Reject and send'
                : sending
                  ? 'Next: write email'
                  : 'Reject'}
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ReasonField({
  ref,
  error,
}: {
  ref: RefObject<HTMLInputElement | null>
  error?: string
}) {
  const { data: viewer } = useQuery(viewerQuery)
  const { data, error: loadError } = useQuery(rejectionReasonsQuery)
  const items = data?.filter((reason) => !reason.archived)
  const { chosen, missing, choose, ...messages } = useManagedChoice({
    items,
    noun: 'reason',
    failed: whyNotLoaded(
      loadError,
      'The reasons could not be loaded. You can still reject without one.',
    ),
    error,
    hint: 'Never shown to the candidate',
  })
  return (
    <div className="grid justify-items-start gap-1 *:w-full">
      <FieldShell label="Reason (optional)" name="reasonId" {...messages}>
        {(props) => (
          <SearchSelect
            {...props}
            ref={ref}
            items={items}
            missing={missing}
            noun="reason"
            none="No reason"
            chosen={chosen}
            onChoose={choose}
          />
        )}
      </FieldShell>
      {viewer?.organization?.canManage && (
        <Link
          to="/settings/rejection-reasons"
          // Nothing typed here is lost. The new list is loaded on return.
          target="_blank"
          rel="noopener"
          className="flex min-h-11 w-fit! items-center text-[15px] font-semibold text-link hover:text-primary"
        >
          Edit in settings
          <span className="sr-only"> (opens in a new tab)</span>
        </Link>
      )}
    </div>
  )
}
