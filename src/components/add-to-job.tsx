import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useHydrated, useNavigate } from '@tanstack/react-router'
import { BriefcaseBusiness } from 'lucide-react'
import { useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import {
  FormError,
  NativeSelectField,
  SubmitButton,
  useForm,
} from '#/components/form.tsx'
import { focusName, useFocusNameAfter } from '#/components/person-header.tsx'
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
import { addToJob, jobStagesQuery } from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { jobStatuses } from '#/lib/jobs.ts'

const schema = z.object({ jobId: z.uuid('Choose a job.') })

type Person = {
  candidateId: string
  /** The application whose resume goes along. Without one, the server takes that
   * of the newest with a resume. */
  applicationId?: string
  name: string
  /** The jobs that the person is in. */
  jobIds: string[]
  hasResume: boolean
}

/** On someone's page: adds them to another job, and opens that application. */
export function AddToJob({
  canAdd,
  ...person
}: Person & {
  /** The dialog stays open without it, to say why nothing was added. */
  canAdd: boolean
}) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const label = person.jobIds.length > 0 ? 'Add to another job' : 'Add to a job'
  return (
    <>
      {canAdd && (
        <OpenButton ref={button} onClick={() => setOpen(true)}>
          {label}
        </OpenButton>
      )}
      {open && (
        <AddToJobDialog
          {...person}
          title={label}
          returnFocus={button}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function OpenButton({
  ref,
  onClick,
  children,
}: {
  ref: RefObject<HTMLButtonElement | null>
  onClick: () => void
  children: ReactNode
}) {
  const hydrated = useHydrated()
  useFocusNameAfter(ref)
  return (
    <Button
      ref={ref}
      variant="ghost"
      size="sm"
      className="text-link hover:bg-tint-strong"
      disabled={!hydrated}
      aria-haspopup="dialog"
      onClick={onClick}
    >
      <BriefcaseBusiness aria-hidden />
      {children}
    </Button>
  )
}

function AddToJobDialog({
  candidateId,
  applicationId,
  name,
  jobIds,
  hasResume,
  title,
  returnFocus,
  onClose,
}: Person & {
  title: string
  returnFocus: RefObject<HTMLElement | null>
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { data, isError } = useQuery(jobStagesQuery)
  const formRef = useRef<HTMLFormElement>(null)
  const [chosen, setChosen] = useState('')
  const { form, errors, clearErrors, formError, pending } = useForm(
    schema,
    async ({ jobId }, _, isOpen) => {
      const jobTitle = data?.find((job) => job.id === jobId)?.title
      const reload = () => queryClient.invalidateQueries({ queryKey: jobsKey })
      const { id } = await addToJob({
        data: { jobId, candidateId, applicationId },
      }).catch((error) => {
        // A teammate may have been faster. The message does not wait for that.
        void reload()
        throw error
      })
      await reload()
      toast.success(`Added to ${jobTitle}`)
      const open = isOpen()
      // Without its form, this dialog is closed. Another can be open by now.
      if (formRef.current) onClose()
      if (!open) return
      await navigate({
        to: '/dashboard/applications/$applicationId',
        params: { applicationId: id },
      })
    },
    (message) => toast.error(`${name} was not added. ${message}`),
  )
  const jobs = data
    ?.filter((job) => job.canMove && !job.isSample && job.status !== 'archived')
    .map((job) => ({
      ...job,
      // The new one is there just before the dialog closes.
      isAdded: !pending && jobIds.includes(job.id),
    }))
  const free = jobs?.filter((job) => !job.isAdded)
  const isEmpty = free?.length === 0
  // Forgotten, so that a job that can be chosen again does not choose itself.
  if (chosen && free && !free.some((job) => job.id === chosen)) setChosen('')
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        className="max-h-[90svh] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus.current?.focus({ preventScroll: true })
          // The button is gone with the right to add people.
          focusName()
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {name} starts in the first stage,{' '}
            {hasResume ? 'with the same resume' : 'without a resume'}. They do
            not get an email.
          </DialogDescription>
        </DialogHeader>
        <form
          {...form}
          ref={formRef}
          className="grid grid-cols-1 gap-4"
          onSubmit={(event) => {
            void form.onSubmit(event)
            // Nothing could be chosen, so that is not the person's mistake.
            if (!free?.length) clearErrors()
          }}
        >
          <NativeSelectField
            label="Job"
            name="jobId"
            value={chosen}
            onChange={(event) => {
              setChosen(event.target.value)
              clearErrors()
            }}
            error={
              jobs
                ? isEmpty
                  ? undefined
                  : errors.jobId
                : isError
                  ? 'The jobs could not be loaded.'
                  : undefined
            }
            hint={
              isEmpty ? 'There is no other job you can add them to.' : undefined
            }
          >
            <option value="">
              {jobs || isError ? 'Choose a job' : 'Loading the jobs…'}
            </option>
            {jobs?.map((job) => (
              <option key={job.id} value={job.id} disabled={job.isAdded}>
                {[
                  job.title,
                  job.status !== 'open' && jobStatuses[job.status],
                  job.isAdded && 'Already added',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </option>
            ))}
          </NativeSelectField>
          <FormError>{formError}</FormError>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <SubmitButton pending={pending}>Add to job</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
