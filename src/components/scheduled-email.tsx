import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ConfirmButton, sayNotSaved, useAction } from '#/components/actions.tsx'
import {
  EmailAttachments,
  unlessStopped,
  useAttachments,
} from '#/components/email-attachments.tsx'
import {
  EmailFields,
  ScheduleFields,
  SenderField,
  useSender,
} from '#/components/email-composer.tsx'
import { personName } from '#/components/feedback.tsx'
import {
  FormError,
  SubmitButton,
  errorMessage,
  useForm,
} from '#/components/form.tsx'
import { LocalTime, viewerTimeZone } from '#/components/time.tsx'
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
import type { Attachment } from '#/lib/application.ts'
import {
  isSendAtProblem,
  scheduledEmailSchema,
  sendAtField,
} from '#/lib/email-templates.ts'
import {
  cancelScheduledEmail,
  editScheduledEmail,
  sendScheduledNow,
} from '#/lib/functions/applications.ts'
import type { ApplicationDetails } from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'

/** What can be done with an email that waits for its time. */
export function ScheduledButtons({
  applicationId,
  emailId,
  onEdit,
}: {
  applicationId: string
  emailId: string
  /** Without it, the email can't be edited. */
  onEdit?: (button: HTMLElement) => void
}) {
  const run = useAction(jobsKey)
  const [sending, setSending] = useState(false)
  const buttons = useRef<HTMLDivElement>(null)
  /** Whether someone is at the buttons, or at the question of one. */
  const isHere = useRef(false)
  // The buttons go away once it is sent or canceled, by anyone, and the focus
  // with them. This comes just before that.
  useLayoutEffect(
    () => () => {
      const { activeElement } = document
      isHere.current ||=
        activeElement?.closest('[role=alertdialog]') != null ||
        buttons.current?.contains(activeElement) === true
    },
    [],
  )
  useEffect(
    () => () => {
      if (isHere.current && document.activeElement === document.body)
        document.getElementById(emailId)?.focus({ preventScroll: true })
    },
    [emailId],
  )
  const data = { applicationId, emailId }

  async function sendNow() {
    if (sending) return
    // Safari gives a button that is clicked no focus.
    isHere.current = true
    setSending(true)
    await run(() => sendScheduledNow({ data }), 'Email queued')
    setSending(false)
  }

  return (
    <div ref={buttons} className="-mx-3.5 -mb-1 flex flex-wrap">
      {onEdit && (
        <Button
          variant="ghost"
          size="sm"
          className="px-3.5"
          onClick={(event) => onEdit(event.currentTarget)}
        >
          Edit
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        // Not disabled, which would lose the focus.
        aria-disabled={sending}
        className="px-3.5 transition aria-disabled:opacity-50 aria-disabled:delay-300"
        onClick={sendNow}
      >
        Send now
      </Button>
      <ConfirmButton
        label="Cancel email"
        ariaLabel="Cancel email"
        title="Cancel this email?"
        description="The candidate does not get it. It stays in the conversation as canceled."
        onConfirm={() =>
          run(() => cancelScheduledEmail({ data }), 'Email canceled')
        }
      />
    </div>
  )
}

export function EditEmailDialog({
  application: { id: applicationId, senders, viewerId },
  email,
  returnFocus,
  onClose,
}: {
  application: ApplicationDetails
  /** As it was when the dialog opened. */
  email: ApplicationDetails['emails'][number]
  /** The button that opens it. */
  returnFocus: HTMLElement
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { id: emailId, draft, scheduledFor, createdAt: savedAt } = email
  const sender = useSender(
    senders,
    {
      id: draft?.from ?? viewerId,
      name: personName(email.sendAs ?? email.sender),
    },
    // An owner or admin who is not on the job can still write themselves.
    ({ name }) => `You can't send this as ${name}. Choose someone else.`,
  )
  const [files, setFiles] = useState<Attachment[]>(() =>
    email.attachments.flatMap(({ name, fileId, size }) =>
      fileId ? { id: fileId, name, size: size ?? 0 } : [],
    ),
  )
  const attachments = useAttachments(files)
  const timeZone = viewerTimeZone()
  const { form, errors, setErrors, clearErrors, formError, pending } = useForm(
    // Its time can pass while the dialog is open. The server then says that the
    // email went.
    scheduledEmailSchema(timeZone, true),
    async (text, _, isOpen) => {
      try {
        await sender.orRefused(
          editScheduledEmail({
            data: {
              applicationId,
              emailId,
              savedAt,
              sendAs: sender.from.id,
              files,
              ...text,
            },
          }),
        )
      } catch (error) {
        // The page behind the dialog shows what became of the email.
        void queryClient.invalidateQueries({ queryKey: jobsKey })
        const message = errorMessage(error)
        if (isOpen() && attachments.refuse(message)) return
        if (!isOpen() || !isSendAtProblem(message)) throw error
        const field = sendAtField(text.sendAt, timeZone)
        setErrors({ [field]: message })
        content.current
          ?.querySelector<HTMLElement>(`input[name=${field}]`)
          ?.focus()
        return
      }
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.success('Email saved')
      // Another email can be open by now.
      if (isOpen()) onClose()
    },
    (message) => sayNotSaved('The email was not changed.', message),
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
          // The button is gone once the email is.
          const target = returnFocus.isConnected
            ? returnFocus
            : document.getElementById(emailId)
          target?.focus({ preventScroll: true })
        }}
      >
        <DialogHeader>
          <DialogTitle>Edit scheduled email</DialogTitle>
          <DialogDescription>
            If nobody saves before{' '}
            {scheduledFor && <LocalTime at={scheduledFor} after="," />} the
            email goes as it was.
          </DialogDescription>
        </DialogHeader>
        <form
          {...form}
          onSubmit={unlessStopped(attachments, form.onSubmit)}
          className="grid grid-cols-1 gap-4"
        >
          <SenderField
            sender={sender}
            senders={senders}
            viewerId={viewerId}
            disabled={pending}
            formError={formError}
            onChange={clearErrors}
          />
          <EmailFields
            subject={draft?.subject}
            body={draft?.body}
            signature={sender.from.signature}
            errors={errors}
            readOnly={pending}
          />
          <EmailAttachments
            attachments={attachments}
            disabled={pending}
            onChange={(next) => {
              setFiles(next)
              clearErrors()
            }}
          />
          <ScheduleFields
            at={scheduledFor ?? undefined}
            errors={errors}
            disabled={pending}
          />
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
