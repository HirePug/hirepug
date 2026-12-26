import type { RefObject } from 'react'
import { useAction } from '#/components/actions.tsx'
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
import { changeJobStatus, jobsKey } from '#/lib/functions/jobs.ts'
import { jobActions } from '#/lib/jobs.ts'
import type { JobStatus, JobVisibility } from '#/lib/jobs.ts'

/** Asks before a job is closed or archived, then does it. */
export function JobStatusDialog({
  open: shown,
  jobId,
  status,
  visibility,
  action,
  returnFocus,
  onClose,
  onDone,
}: {
  open: boolean
  jobId: string
  status: JobStatus
  visibility: JobVisibility
  action: 'close' | 'archive'
  /** The button that opens it. */
  returnFocus?: RefObject<HTMLElement | null>
  onClose: () => void
  onDone?: () => void
}) {
  const run = useAction(jobsKey)
  const open = status === 'open'
  const archive = action === 'archive'
  const unlisted = visibility === 'unlisted'
  return (
    <AlertDialog open={shown} onOpenChange={(next) => !next && onClose()}>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus?.current?.focus()
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>
            {archive ? 'Archive this job?' : 'Close this job?'}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {!archive
              ? `${unlisted ? 'Its link stops working for the public' : 'It comes off your careers page'} and nobody new can apply. The people already in the running stay where they are.`
              : open
                ? `${unlisted ? "The job's link stops working for the public and the job moves" : 'Archiving takes the job off your careers page and moves it'} to Archived. Everyone's details are kept.`
                : "Archiving moves the job to Archived. Everyone's details are kept."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>
            {open ? 'Keep it open' : 'Cancel'}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={async () => {
              const done = await run(
                () => changeJobStatus({ data: { jobId, action } }),
                jobActions[action].done,
              )
              if (done) onDone?.()
            }}
          >
            {archive ? 'Archive job' : 'Close job'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
