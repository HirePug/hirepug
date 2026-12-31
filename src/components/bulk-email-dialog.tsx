import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useBlocker } from '@tanstack/react-router'
import { cn } from 'cn'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  confirmLeaving,
  hasUnsavedText,
} from '#/components/candidate-stepper.tsx'
import {
  EmailAttachments,
  unlessStopped,
  useAttachments,
} from '#/components/email-attachments.tsx'
import {
  EmailFields,
  EmailNotSetUp,
  TemplateField,
  sayNotSent,
  useSendOnce,
} from '#/components/email-composer.tsx'
import {
  FormError,
  SubmitButton,
  errorMessage,
  useForm,
} from '#/components/form.tsx'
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
import { bulkLeftText, emailsLeftText } from '#/lib/email-limit.ts'
import { emailSchema } from '#/lib/email-templates.ts'
import {
  emailsLeftQuery,
  signatureQuery,
  templatesQuery,
} from '#/lib/functions/emails.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { isRefusal } from '#/lib/jobs.ts'

type BulkEmail = {
  subject: string
  body: string
  files: Attachment[]
  /** The same when it is sent again after a failure. */
  requestId: string
}

/** Loads what the dialog shows, so that it does not grow while it is open. */
export function usePreparedEmail(enabled: boolean) {
  useQuery({ ...templatesQuery, enabled })
  useQuery({ ...signatureQuery, enabled })
  useQuery({ ...emailsLeftQuery, enabled })
}

const ownForm = '[role=dialog] form'

/** Writes one email to several people, each with their own details. */
export function BulkEmailDialog({
  count,
  who,
  onSend,
  onClose,
  onFocusBack,
}: {
  /** How many people it is for. */
  count: number
  /** Such as "3 candidates". */
  who: string
  /** Returns once it is saved, and reports that. Fails if it is not: the dialog
   * then says why, and keeps the text. */
  onSend: (email: BulkEmail) => Promise<void>
  onClose: () => void
  /** Gives the focus back once it has closed. */
  onFocusBack: () => void
}) {
  const queryClient = useQueryClient()
  const { data: signature } = useQuery(signatureQuery)
  const { data: left } = useQuery(emailsLeftQuery)
  const [files, setFiles] = useState<Attachment[]>([])
  const attachments = useAttachments(files)
  const { sendOnce, mayBeSaved } = useSendOnce()
  const { form, errors, clearErrors, formError, pending } = useForm(
    emailSchema,
    async (email, _, isOpen) => {
      try {
        await sendOnce(isOpen, (requestId) =>
          onSend({ ...email, files, requestId }),
        )
      } catch (error) {
        const message = errorMessage(error)
        void queryClient.invalidateQueries({ queryKey: jobsKey })
        // The page can go away with the update.
        if (isRefusal(message)) toast.error(message)
        if (isOpen() && attachments.refuse(message)) return
        throw error
      }
      onClose()
    },
    (message) =>
      sayNotSent(
        'No email was sent.',
        'The emails may not have been sent.',
        message,
      ),
  )
  const changeFiles = (next: Attachment[]) => {
    setFiles(next)
    clearErrors()
  }

  const focused = useRef<HTMLElement>(null)
  /** Asks first when something would be lost, and does nothing while it sends:
   * the emails would go anyway. Returns whether it closes. */
  function close() {
    if (pending || (hasUnsavedText(ownForm) && !confirmLeaving())) {
      // A click beside the dialog has taken the focus out of it.
      if (document.activeElement === document.body)
        focused.current?.focus({ preventScroll: true })
      return false
    }
    onClose()
    return true
  }
  useBlocker({
    // Not for a search of the table that takes effect only now.
    shouldBlockFn: ({ current, next, action }) =>
      !(action === 'REPLACE' && current.pathname === next.pathname) && !close(),
    enableBeforeUnload: () => hasUnsavedText(ownForm),
  })

  const content = useRef<HTMLDivElement>(null)
  // The error makes the dialog longer, and would push the buttons out of view. So
  // does the line about the limit, whose number comes after the error.
  useEffect(() => {
    if (formError) content.current?.scrollTo(0, content.current.scrollHeight)
  }, [formError, left])
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent
        ref={content}
        showCloseButton={!pending}
        className="max-h-[90svh] overflow-y-auto"
        onFocus={({ target }) => {
          focused.current = target
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onFocusBack()
        }}
      >
        <DialogHeader>
          <DialogTitle className="pr-8">Write to {who}</DialogTitle>
          <DialogDescription>
            Each person gets their own email, and does not see who else gets it.
          </DialogDescription>
        </DialogHeader>
        <form
          {...form}
          onSubmit={unlessStopped(attachments, form.onSubmit)}
          className="grid grid-cols-1 gap-4"
        >
          <EmailNotSetUp />
          <TemplateField
            files={files}
            onFiles={changeFiles}
            disabled={pending}
          />
          <EmailFields
            signature={signature}
            errors={errors}
            readOnly={pending}
          />
          <EmailAttachments
            attachments={attachments}
            disabled={pending}
            onChange={changeFiles}
          />
          {left && (
            <p
              className={cn(
                'leading-normal',
                left.left < count
                  ? 'rounded-2xl bg-cream px-4 py-3'
                  : 'text-[15px] text-muted-foreground',
              )}
            >
              {/* After a lost answer, the number can be from after the emails. */}
              {mayBeSaved ? emailsLeftText(left) : bulkLeftText(left, count)}
            </p>
          )}
          <FormError>{formError}</FormError>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={pending}>
                Cancel
              </Button>
            </DialogClose>
            <SubmitButton pending={pending}>
              {pending ? 'Sending…' : 'Send'}
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
