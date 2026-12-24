import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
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
import { rejectSchema } from '#/lib/application.ts'
import { emailSchema } from '#/lib/email-templates.ts'
import type { ApplicationChange } from '#/lib/functions/applications.ts'
import { templatesQuery } from '#/lib/functions/emails.ts'
import { rejectionReasonsQuery } from '#/lib/functions/rejection-reasons.ts'
import { viewerQuery } from '#/lib/functions/session.ts'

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
    async ({ reasonId, details, ...email }) => {
      const change = {
        action: 'reject',
        reasonId,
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
          <ReasonField error={errors.reasonId} />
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

function ReasonField({ error }: { error?: string }) {
  const { data: viewer } = useQuery(viewerQuery)
  const { data, isError } = useQuery(rejectionReasonsQuery)
  const [chosen, setChosen] = useState<{ id: string; name: string }>()
  const reasons = data?.filter((reason) => !reason.archived) ?? []
  // Someone archived or deleted it. It stays chosen, so that nobody is
  // rejected without a reason by accident.
  const gone =
    data && chosen && !reasons.some((reason) => reason.id === chosen.id)
  return (
    <div className="grid justify-items-start gap-1 *:w-full">
      <NativeSelectField
        label="Reason (optional)"
        name="reasonId"
        error={
          gone
            ? `"${chosen.name}" is no longer in the list. Choose another reason.`
            : isError && !data
              ? 'The reasons could not be loaded. You can still reject without one.'
              : error
        }
        hint={data || isError ? undefined : 'Loading the reasons…'}
        value={chosen?.id ?? ''}
        onChange={(event) =>
          setChosen(reasons.find((reason) => reason.id === event.target.value))
        }
      >
        <option value="">No reason</option>
        {gone && <option value={chosen.id}>{chosen.name}</option>}
        {reasons.map((reason) => (
          <option key={reason.id} value={reason.id}>
            {reason.name}
          </option>
        ))}
      </NativeSelectField>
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
