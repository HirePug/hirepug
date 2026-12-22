import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { EmailFields, EmailNotSetUp } from '#/components/email-dialog.tsx'
import {
  FormError,
  NativeSelectField,
  SubmitButton,
  TextareaField,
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
import { rejectSchema, rejectionReasons } from '#/lib/application.ts'
import { emailSchema } from '#/lib/email-templates.ts'
import type { ApplicationChange } from '#/lib/functions/applications.ts'
import { templatesQuery } from '#/lib/functions/emails.ts'

export function RejectDialog({
  who,
  onReject,
  onClose,
}: {
  /** Such as "Ada" or "3 candidates". */
  who: string
  /** Returns whether it worked. If not, the dialog keeps the text. */
  onReject: (change: ApplicationChange) => Promise<boolean>
  onClose: () => void
}) {
  const [sending, setSending] = useState(false)
  const { data } = useQuery(templatesQuery)
  const template = data?.templates.find((row) => row.kind === 'rejection')
  const { form, errors, formError, pending } = useForm(
    sending ? rejectSchema.extend(emailSchema.shape) : rejectSchema,
    async ({ reason, details, ...email }) => {
      const change = {
        action: 'reject',
        reason,
        details,
        email: 'subject' in email ? emailSchema.parse(email) : undefined,
      } as const
      if (await onReject(change)) onClose()
    },
  )
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Reject {who}?</DialogTitle>
          <DialogDescription>
            Only your team sees the reason. You can undo a rejection later, but
            not an email.
          </DialogDescription>
        </DialogHeader>
        <form {...form} className="grid gap-4">
          <NativeSelectField
            label="Reason (optional)"
            name="reason"
            error={errors.reason}
            defaultValue=""
          >
            <option value="">No reason</option>
            {rejectionReasons.map((reason) => (
              <option key={reason}>{reason}</option>
            ))}
          </NativeSelectField>
          <TextareaField
            label="Details (optional)"
            name="details"
            error={errors.details}
          />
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
          {sending && (
            <>
              <EmailNotSetUp />
              <EmailFields
                subject={template?.subject}
                body={template?.body}
                errors={errors}
              />
              <p className="text-[15px] text-muted-foreground">
                HirePug replaces the words in {'{{brackets}}'} for each
                candidate.
              </p>
            </>
          )}
          <FormError>{formError}</FormError>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <SubmitButton pending={pending} variant="destructive">
              {sending ? 'Reject and send' : 'Reject'}
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
