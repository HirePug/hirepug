import { useQueryClient } from '@tanstack/react-query'
import { Link, useHydrated, useNavigate } from '@tanstack/react-router'
import { cn } from 'cn'
import { Bookmark, BookmarkPlus } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useId, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { toast } from 'sonner'
import {
  sayNotSaved,
  useRefusalToast,
  useReport,
  whileBusy,
} from '#/components/actions.tsx'
import { PersonCell, personLinkClass } from '#/components/application-table.tsx'
import { CandidateFields } from '#/components/candidate-form.tsx'
import { useClickBeside } from '#/components/click-beside.ts'
import {
  FormError,
  SubmitButton,
  errorMessage,
  useForm,
} from '#/components/form.tsx'
import {
  useFocusNameAfter,
  useLeavePerson,
} from '#/components/person-header.tsx'
import { nameId } from '#/components/stage-change.tsx'
import { formatAgo, useTimeZone } from '#/components/time.tsx'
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
import { Button } from '#/components/ui/button.tsx'
import {
  Dialog,
  DialogBottom,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog.tsx'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#/components/ui/table.tsx'
import { candidateSchema } from '#/lib/application.ts'
import type { ApplicationDetails } from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import {
  addPersonToPool,
  addToPool,
  removeFromPool,
  talentPoolKey,
} from '#/lib/functions/talent-pool.ts'
import type { TalentPool } from '#/lib/functions/talent-pool.ts'

declare module '@tanstack/history' {
  interface HistoryState {
    /** Whether a candidate's page was opened from the talent pool. */
    fromPool?: boolean
  }
}

/** The people in the pool. */
export function PoolRows({
  rows,
  onTagsClose,
}: {
  rows: TalentPool['rows']
  onTagsClose: (row: TalentPool['rows'][number]) => void
}) {
  const timeZone = useTimeZone()
  const hydrated = useHydrated()
  return (
    <Table className="min-w-[640px] table-fixed">
      <TableHeader>
        <TableRow>
          <TableHead className="w-[45%]">Name</TableHead>
          <TableHead className="w-[25%]">Location</TableHead>
          <TableHead>Added</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id} className="relative">
            <PersonCell
              row={row}
              canTag
              onTagsClose={() => onTagsClose(row)}
              link={
                <Link
                  id={nameId(row.id)}
                  to="/dashboard/candidates/$candidateId"
                  params={{ candidateId: row.id }}
                  state={{ fromPool: true }}
                  // Not in the tables whose columns follow their content: a name
                  // would get no room there.
                  className={cn(personLinkClass, 'wrap-anywhere')}
                >
                  {row.fullName}
                </Link>
              }
            />
            <TableCell className="py-2.5 wrap-anywhere whitespace-normal">
              {row.location}
            </TableCell>
            <TableCell className="py-2.5 whitespace-normal">
              <div className="grid gap-px">
                {/* The server's text can be from before midnight, and React keeps
                    it. A new key replaces it. */}
                <span key={String(hydrated)} suppressHydrationWarning>
                  {formatAgo(row.addedAt, timeZone)}
                </span>
                {row.addedBy && (
                  <span className="text-sm wrap-anywhere text-muted-foreground">
                    {row.addedBy}
                  </span>
                )}
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/** Adds someone by hand, then opens their page. */
export function AddToPoolDialog({
  returnFocus,
  onClose,
}: {
  /** The button that opened it. Gets the focus afterwards. */
  returnFocus: RefObject<HTMLElement | null>
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const orRefused = useRefusalToast()
  const navigate = useNavigate()
  const formRef = useRef<HTMLFormElement>(null)
  const { form, errors, formError, pending } = useForm(
    candidateSchema,
    async (_, raw, isOpen) => {
      const { id, keptDetails } = await orRefused(
        addPersonToPool({ data: raw }),
      )
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.success(
        keptDetails
          ? 'Added to the talent pool. Your team already had details for this person, and those were kept.'
          : 'Added to the talent pool',
      )
      const open = isOpen()
      // Without its form, this dialog is closed. Another can be open by now.
      if (formRef.current) onClose()
      if (!open) return
      await navigate({
        to: '/dashboard/candidates/$candidateId',
        params: { candidateId: id },
        state: { fromPool: true },
      })
    },
    (message, { fullName }) =>
      sayNotSaved(`${fullName} was not added.`, message),
  )
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent
        className="max-h-[90svh] scroll-pb-36 overflow-y-auto pb-0"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>Add to talent pool</DialogTitle>
          <DialogDescription>They do not get an email.</DialogDescription>
        </DialogHeader>
        <form {...form} ref={formRef} className="grid gap-4">
          <CandidateFields errors={errors} />
          <DialogBottom>
            <FormError>{formError}</FormError>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
              <SubmitButton pending={pending}>Add to talent pool</SubmitButton>
            </DialogFooter>
          </DialogBottom>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** The last error, until the next change works. */
let failed: string | number = ''

/** On someone's page: adds them to the pool, or says who did and removes them.
 * One button for both, so that it keeps the focus. */
export function PoolButton({
  candidateId,
  name,
  hasPersonalData,
  pool,
}: {
  candidateId: string
  name: string
  /** Whether the page has the part where the viewer can delete them. */
  hasPersonalData?: boolean
  /** Null: they are not in it. */
  pool: ApplicationDetails['pool']
}) {
  const queryClient = useQueryClient()
  const report = useReport(jobsKey)
  const leave = useLeavePerson()
  const hydrated = useHydrated()
  const [busy, setBusy] = useState(false)
  const [opened, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const textId = useId()
  // A teammate can remove them while it is open.
  const open = opened && pool !== null
  useClickBeside({
    open,
    isInside: (target) => box.current?.contains(target) ?? false,
    onClose: () => setOpen(false),
  })

  useFocusNameAfter(button)

  async function change(save: () => Promise<unknown>, done: string) {
    setBusy(true)
    try {
      await save()
      toast.dismiss(failed)
      // A list that loads for the first time can be from before the change, and
      // reloading does not ask for it again. Silent, and not awaited: a page that
      // waits for it then gets the answer of the reload, instead of failing.
      void queryClient.cancelQueries(
        { queryKey: talentPoolKey, type: 'active' },
        { silent: true },
      )
      await report(done)
    } catch (error) {
      failed = toast.error(errorMessage(error))
      await queryClient.invalidateQueries({ queryKey: jobsKey })
    }
    setBusy(false)
  }
  const add = () =>
    change(
      () => addToPool({ data: { candidateIds: [candidateId] } }),
      'Added to the talent pool',
    )
  const remove = () =>
    change(async () => {
      const { isVisible } = await removeFromPool({ data: { candidateId } })
      // The pool would open with them in it. Not a list that loads for the first
      // time: a page can be waiting for it.
      queryClient.removeQueries({
        queryKey: talentPoolKey,
        type: 'inactive',
        predicate: ({ state }) => state.data !== undefined,
      })
      if (!isVisible) await leave(candidateId, { view: 'pool' })
    }, 'Removed from the talent pool')

  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Anchor asChild>
          <Button
            ref={button}
            variant="ghost"
            size="sm"
            className={`text-link hover:bg-tint-strong ${whileBusy}`}
            disabled={!hydrated}
            aria-disabled={busy}
            aria-haspopup={pool ? 'dialog' : undefined}
            aria-expanded={pool ? open : undefined}
            onClick={() => {
              if (busy) return
              if (pool) setOpen(!open)
              else void add()
            }}
          >
            {pool ? (
              <Bookmark aria-hidden className="fill-current" />
            ) : (
              <BookmarkPlus aria-hidden />
            )}
            {pool ? 'In talent pool' : 'Add to talent pool'}
          </Button>
        </Popover.Anchor>
        {pool && (
          <Popover.Portal>
            <Popover.Content
              ref={box}
              aria-label="Talent pool"
              aria-describedby={textId}
              align="start"
              sideOffset={4}
              collisionPadding={8}
              className="z-1000000000 grid w-[min(20rem,calc(100vw-1rem))] justify-items-start gap-2 rounded-[14px] border border-input bg-popover p-4 text-popover-foreground shadow-[0_8px_24px_rgb(20_50_90/0.18)]"
              onCloseAutoFocus={(event) => {
                event.preventDefault()
                // Someone can be somewhere else by now, or in the question.
                if (document.activeElement === document.body) {
                  button.current?.focus({ preventScroll: true })
                }
              }}
            >
              <div id={textId} className="grid gap-2 wrap-anywhere">
                <p>
                  Added {pool.addedBy && `by ${pool.addedBy} `}on{' '}
                  {pool.addedAt.toLocaleDateString('en-GB', {
                    dateStyle: 'long',
                  })}
                </p>
                {!pool.canRemove && (
                  <p className="text-muted-foreground">
                    {pool.hasAnyApplication
                      ? 'Their only application is in the sample job, which does not count'
                      : 'They have no application'}
                    , so removing them means deleting them. Owners and admins
                    can{' '}
                    {hasPersonalData
                      ? 'do that below, under Personal data.'
                      : 'delete them.'}
                  </p>
                )}
              </div>
              {pool.canRemove && (
                <Button
                  variant="destructive-outline"
                  size="sm"
                  onClick={() => {
                    setOpen(false)
                    setAsking(true)
                  }}
                >
                  Remove from talent pool
                </Button>
              )}
            </Popover.Content>
          </Popover.Portal>
        )}
      </Popover.Root>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (document.activeElement === document.body) {
              button.current?.focus({ preventScroll: true })
            }
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">
              Remove {name} from the talent pool?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Their applications stay. If your company deletes candidates
              automatically, the days count from their last application again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                // It can still be clicked while it fades out.
                if (asking) void remove()
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
