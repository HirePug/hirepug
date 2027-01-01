import { useHydrated } from '@tanstack/react-router'
import { useId, useImperativeHandle, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { flushSync } from 'react-dom'
import { whileBusy } from '#/components/actions.tsx'
import { confirmLeaving } from '#/components/candidate-stepper.tsx'
import { takeSecondClick } from '#/components/click-beside.ts'
import {
  StageReviews,
  deletedStage,
  reviewsHeading,
} from '#/components/reviews.tsx'
import type {
  OpenedStage,
  ReviewFormHandle,
  Stage,
} from '#/components/reviews.tsx'
import { StageDot } from '#/components/stage-dot.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from '#/components/ui/dialog.tsx'
import type { ApplicationDetails } from '#/lib/functions/applications.ts'

/** All stages of the job. Each opens its drawer, and moves nobody. */
export function StageRow({
  application: { stages, stageId },
  onOpen,
}: {
  application: ApplicationDetails
  onOpen: (opened: OpenedStage) => void
}) {
  const hydrated = useHydrated()
  return (
    <div role="group" aria-label="Stages" className="flex flex-wrap gap-2">
      {stages.map(({ id, name, kind }, position) => {
        const isCurrent = id === stageId
        return (
          <Button
            key={id}
            data-stage={id}
            variant="outline"
            size="sm"
            aria-current={isCurrent ? 'step' : undefined}
            aria-haspopup="dialog"
            disabled={!hydrated}
            className={`h-auto min-h-11 max-w-full shrink rounded-3xl py-1.5 text-left whitespace-normal ${isCurrent ? 'border-2 border-primary bg-tint-strong font-bold' : 'font-medium'}`}
            onClick={(event) =>
              onOpen({
                stageId: id,
                name,
                opener: event.currentTarget,
                isWriting: false,
              })
            }
          >
            <StageDot kind={kind} position={position} />
            <span className="min-w-0 wrap-anywhere">{name}</span>
          </Button>
        )
      })}
    </div>
  )
}

/** The reviews of one stage, and what comes after them. Stays with its stage when
 * the candidate moves, or the stage is renamed or deleted. */
export function StageDrawer({
  application,
  opened,
  busy,
  close,
  focusNext,
  onMove,
  onReject,
  onClose,
}: {
  application: ApplicationDetails
  opened: OpenedStage
  /** While the candidate is moved or rejected. */
  busy: boolean
  /** Gets what "Close" does, for Back. */
  close: RefObject<(() => void) | null>
  /** What gets the focus after the drawer, if not what opened it. */
  focusNext: RefObject<HTMLElement | null>
  /** Tells whether it worked. */
  onMove: (stage: Stage) => Promise<boolean>
  onReject: (button: RefObject<HTMLElement | null>) => void
  onClose: () => void
}) {
  const { stages, reviews, status, canWork } = application
  const at = stages.findIndex(({ id }) => id === opened.stageId)
  const live = stages[at]
  /** As it was last, once it is deleted. */
  const [stage, setStage] = useState<Stage>(
    live ?? { id: '', name: opened.name, scorecard: [] },
  )
  if (live && live !== stage) setStage(live)
  const isCurrent = live?.id === application.stageId
  const next = stages[at + 1]
  const canEnd =
    canWork && isCurrent && (status === 'active' || status === 'hired')

  const nextId = useId()
  const title = useRef<HTMLHeadingElement>(null)
  const rejectButton = useRef<HTMLButtonElement>(null)
  const form = useRef<ReviewFormHandle>(null)
  // Of this page: another one can be open once the drawer has gone.
  const [heading] = useState(reviewsHeading)
  const [leaving, setLeaving] = useState(false)
  /** Saves a draft that waits, and asks if something would still be lost. Stays
   * to show why, when what was being submitted or deleted was not. */
  async function mayLeave() {
    if (leaving) return false
    setLeaving(true)
    const worked = (await form.current?.settled()) ?? true
    const isSaved = worked && ((await form.current?.save()) ?? true)
    // Gone by now, with the page.
    if (!title.current) return false
    setLeaving(false)
    return worked && (isSaved || confirmLeaving())
  }
  async function leave() {
    // At once, for `useBackCloses`.
    if (await mayLeave()) flushSync(onClose)
  }
  useImperativeHandle(close, () => leave)

  return (
    <Dialog open onOpenChange={leave}>
      <DialogContent
        data-stage-drawer
        aria-describedby={undefined}
        showCloseButton={false}
        className="top-0 right-0 left-auto h-dvh max-w-full translate-none scroll-pt-40 scroll-pb-28 content-start gap-0 overflow-y-auto rounded-none p-0 data-[state=open]:slide-in-from-right data-[state=open]:zoom-in-100 motion-reduce:animate-none sm:max-w-[560px]"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          title.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const wanted = focusNext.current ?? opened.opener
          focusNext.current = null
          if (wanted.isConnected) {
            wanted.focus({ preventScroll: true })
            wanted.scrollIntoView({ block: 'nearest' })
          } else if (heading?.isConnected) {
            heading.tabIndex = -1
            heading.focus()
          }
        }}
      >
        <div className="sticky top-0 z-[1] flex items-start justify-between gap-4 border-b border-border bg-background px-5 py-4 sm:px-7">
          <DialogTitle
            ref={title}
            tabIndex={-1}
            className="min-w-0 pt-2 text-xl wrap-anywhere"
          >
            {live ? live.name : deletedStage(stage.name)}
          </DialogTitle>
          <DialogClose asChild>
            <Button
              variant="outline"
              size="sm"
              aria-disabled={leaving}
              className={whileBusy}
            >
              Close
            </Button>
          </DialogClose>
        </div>
        <div className="grid grid-cols-1 gap-6 px-5 pt-5 pb-28 sm:px-7">
          <StageReviews
            applicationId={application.id}
            stage={stage}
            reviews={reviews.find((row) =>
              live
                ? row.stageId === live.id
                : row.stageId === null && row.stageName === stage.name,
            )}
            isCurrent={isCurrent}
            isGone={!live}
            canManageJob={application.canManageJob}
            startsOpen={opened.isWriting}
            title={title}
            form={form}
          />
          {canEnd && (
            <div className="grid grid-cols-1 gap-3 border-t border-border pt-5">
              {next && next.kind !== 'hired' && status === 'active' && (
                <p id={nextId} className="wrap-anywhere">
                  Next: {next.name}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {next && status === 'active' && (
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-describedby={
                      next.kind === 'hired' ? undefined : nextId
                    }
                    aria-disabled={busy}
                    className={whileBusy}
                    onClick={async () => {
                      if (busy) return
                      takeSecondClick()
                      if (!(await mayLeave())) return
                      const worked = await onMove(next)
                      // Saves what was typed meanwhile. Not when the drawer
                      // was closed by hand.
                      if (!worked || !(await mayLeave())) return
                      focusNext.current = document.querySelector<HTMLElement>(
                        `[data-stage="${next.id}"]`,
                      )
                      onClose()
                    }}
                  >
                    {next.kind === 'hired'
                      ? 'Mark hired'
                      : 'Advance to next stage'}
                  </Button>
                )}
                <Button
                  ref={rejectButton}
                  size="sm"
                  variant="destructive-outline"
                  aria-disabled={busy}
                  className={whileBusy}
                  onClick={async () => {
                    if (!busy && (await mayLeave())) onReject(rejectButton)
                  }}
                >
                  Reject…
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
