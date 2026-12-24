import type { RefObject } from 'react'
import { CopyButton } from '#/components/actions.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog.tsx'
import { shareLinks } from '#/lib/careers.ts'
import type { JobVisibility } from '#/lib/jobs.ts'

const boxClass =
  'flex flex-col items-start gap-2.5 rounded-[14px] bg-tint px-[18px] py-4'

/** Helps to spread the word about a job that was just published. */
export function ShareJobDialog({
  open,
  job,
  returnFocus,
  onClose,
}: {
  open: boolean
  job: {
    title: string
    visibility: JobVisibility
    publicUrl: string
    embedCode: string
  }
  /** Gets the focus afterwards: the Publish button is gone by then. */
  returnFocus: RefObject<HTMLElement | null>
  onClose: () => void
}) {
  const unlisted = job.visibility === 'unlisted'
  const links = shareLinks(job.title, job.publicUrl)
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="max-h-[90svh] gap-5 overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>Your job is live</DialogTitle>
          <DialogDescription>
            {unlisted
              ? 'Only people with the link can find this job.'
              : 'Share it to get your first applicants.'}
          </DialogDescription>
        </DialogHeader>
        <div className={boxClass}>
          <span className="[overflow-wrap:anywhere]">{job.publicUrl}</span>
          <CopyButton size="sm" text={job.publicUrl} />
        </div>
        {!unlisted && (
          <>
            <div className="flex flex-wrap gap-3">
              <Button asChild variant="outline" size="sm">
                <a href={links.x} target="_blank" rel="noopener noreferrer">
                  Share on X
                </a>
              </Button>
              <Button asChild variant="outline" size="sm">
                <a
                  href={links.linkedin}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Share on LinkedIn
                </a>
              </Button>
            </div>
            <div className={boxClass}>
              <p className="text-[15px] leading-[1.45]">
                Paste this code into your own website to show all your open
                jobs, not only this one.
              </p>
              <code className="font-mono text-[15px] leading-[1.6] [overflow-wrap:anywhere]">
                {job.embedCode}
              </code>
              <CopyButton
                variant="secondary"
                size="sm"
                text={job.embedCode}
                what="code"
              />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
