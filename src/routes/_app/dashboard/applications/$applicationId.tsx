import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import {
  Link,
  createFileRoute,
  useHydrated,
  useLocation,
  useRouterState,
} from '@tanstack/react-router'
import {
  ArrowRight,
  CalendarCheck,
  CalendarClock,
  CalendarPlus,
  CalendarX,
  Check,
  ChevronDown,
  CircleX,
  Download,
  Eye,
  LogOut,
  Mail,
  NotebookPen,
  Send,
  Star,
  Tag,
  ThumbsDown,
  ThumbsUp,
  Undo2,
  UserPlus,
} from 'lucide-react'
import { Tabs } from 'radix-ui'
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { flushSync } from 'react-dom'
import { z } from 'zod'
import { AddToJob } from '#/components/add-to-job.tsx'
import { useAction, whileBusy } from '#/components/actions.tsx'
import { StatusBadge } from '#/components/application-table.tsx'
import { useBackCloses } from '#/components/back-closes.ts'
import { CandidateDetails } from '#/components/candidate-form.tsx'
import {
  CandidateStepper,
  useUnsavedQuestion,
} from '#/components/candidate-stepper.tsx'
import {
  Conversation,
  EmailStatus,
  OlderEmailsButton,
  OlderUnreadNote,
  automaticEmailText,
  isOnScreen,
  notLoaded,
  timeOf,
  useOlderEmails,
} from '#/components/conversation.tsx'
import type { LoadOlder } from '#/components/conversation.tsx'
import {
  EmailComposer,
  goToComposer,
  messageOf,
  showField,
} from '#/components/email-composer.tsx'
import { Notes, personName } from '#/components/feedback.tsx'
import { Interviews } from '#/components/interviews.tsx'
import {
  NotFoundPart,
  Section,
  TextOrLink,
  notFoundTitle,
  tabLink,
  tabRow,
} from '#/components/page.tsx'
import { RejectDialog } from '#/components/reject-dialog.tsx'
import { BackIcon, DownloadIcon } from '#/components/icons.tsx'
import { PersonHeader, backLinkClass } from '#/components/person-header.tsx'
import { Reviews } from '#/components/reviews.tsx'
import type { OpenedStage } from '#/components/reviews.tsx'
import {
  EditEmailDialog,
  ScheduledButtons,
} from '#/components/scheduled-email.tsx'
import { PersonTags } from '#/components/tags.tsx'
import { PoolButton } from '#/components/talent-pool.tsx'
import { StageDot } from '#/components/stage-dot.tsx'
import { closeMovedBack } from '#/components/stage-change.tsx'
import { StageDrawer, StageRow } from '#/components/stage-drawer.tsx'
import {
  LocalTime,
  RoomForAnyDay,
  formatDate,
  useTimeZone,
} from '#/components/time.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select.tsx'
import { arrival, resumeTypes } from '#/lib/application.ts'
import { withAutomaticEmails } from '#/lib/email-limit.ts'
import { isUnsent } from '#/lib/email-templates.ts'
import {
  applicationQuery,
  changeApplication,
  markEmailsRead,
  oldestEmail,
  showAsRead,
} from '#/lib/functions/applications.ts'
import type {
  ApplicationChange,
  ApplicationDetails,
  ApplicationEmail as Email,
} from '#/lib/functions/applications.ts'
import { askIfEmailIsSetUp } from '#/lib/functions/emails.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import {
  markRead,
  showAsRead as showNotificationsAsRead,
} from '#/lib/functions/notifications.ts'
import { rejectionReasonsQuery } from '#/lib/functions/rejection-reasons.ts'
import {
  askForScorecards,
  scorecardsQuery,
} from '#/lib/functions/scorecards.ts'
import { whyNotLoaded } from '#/lib/page-organization.ts'

const titleOf = ({ candidate, job }: ApplicationDetails) =>
  `${candidate.fullName}, ${job.title} · HirePug`

export const Route = createFileRoute(
  '/_app/dashboard/applications/$applicationId',
)({
  validateSearch: z.object({
    /** The tab of the timeline to start with. */
    tab: z.enum(['emails', 'notes']).optional().catch(undefined),
  }),
  loader: async ({ context: { queryClient }, params }) => {
    const [application] = await Promise.all([
      queryClient.ensureQueryData(applicationQuery(params.applicationId)),
      askIfEmailIsSetUp(queryClient),
      askForScorecards(queryClient),
    ])
    return application
  },
  head: ({ loaderData, match }) => ({
    meta: [
      {
        title:
          match.status === 'notFound'
            ? notFoundTitle
            : loaderData
              ? titleOf(loaderData)
              : 'Application · HirePug',
      },
    ],
  }),
  component: Application,
  notFoundComponent: NotFoundPart,
})

function Application() {
  const { applicationId } = Route.useParams()
  const query = applicationQuery(applicationId)
  const { data: application } = useSuspenseQuery(query)
  const loadOlder = useOlderEmails(query.queryKey, applicationId)
  // For the form in the drawer of a stage: what nothing on the page uses would be
  // forgotten after a while, and the form would move when it has loaded again.
  useQuery(scorecardsQuery)
  // The route sets its title only when it loads, not when the name changes.
  const title = titleOf(application)
  useEffect(() => {
    document.title = title
  }, [title])
  useUnsavedQuestion()
  // A new key empties the forms when going to another application.
  return (
    <ApplicationParts
      key={applicationId}
      application={application}
      loadOlder={loadOlder}
    />
  )
}

function ApplicationParts({
  application,
  loadOlder,
}: {
  application: ApplicationDetails
  loadOlder: LoadOlder
}) {
  const search = Route.useSearch()
  const [tab, setTab] = useState<string>(search.tab ?? 'activity')
  const [drawer, setDrawer] = useState<OpenedStage>()
  const composer = useRef<HTMLFormElement>(null)
  // A link to a tab loses its #timeline when someone has to sign in first. They
  // would be at the top of the page, with the tab out of sight.
  const navigate = Route.useNavigate()
  // Both from `location`, which is already the next page while that one loads.
  const lostHash = useLocation({
    select: ({ search: { tab: to }, hash }) =>
      (to === 'emails' || to === 'notes') && !hash,
  })
  useEffect(() => {
    if (!lostHash) return
    void navigate({
      search: true,
      state: true,
      hash: 'timeline',
      replace: true,
      // The page stays, with what is typed in it.
      ignoreBlocker: true,
    })
  }, [lostHash, navigate])
  // Whoever opens the application has seen what they were told about it, but not
  // what came after the page was read.
  const queryClient = useQueryClient()
  const { newestUnread } = application
  useEffect(() => {
    if (!newestUnread) return
    const which = { applicationId: application.id, upTo: newestUnread }
    markRead({ data: which }).then(
      (marked) => {
        if (marked) void showNotificationsAsRead(queryClient, which)
      },
      // They stay unread, and nobody has to do anything about that.
      () => {},
    )
  }, [application.id, newestUnread, queryClient])
  // Once the router is done with this page, and has scrolled it.
  const hash = useRouterState({
    select: ({ resolvedLocation }) =>
      resolvedLocation?.pathname.endsWith(application.id)
        ? resolvedLocation.hash
        : undefined,
  })
  const [arrived, setArrived] = useState(false)
  const isWriting = useRef(false)
  useLayoutEffect(() => {
    // Without one, #timeline is on its way.
    if (arrived || hash === undefined || (search.tab && !hash)) return
    setArrived(true)
    // Whoever was faster stays there. The router has just moved the page.
    const field =
      document.activeElement?.closest('input, textarea, select') ??
      (isWriting.current && messageOf(composer))
    if (field) return showField(field)
    if (tab !== 'emails') return
    // From "Answer" on the candidate's page.
    if (hash === 'answer') goToComposer(composer)
    else goToFirstUnread(application)
  }, [arrived, hash, search.tab, tab, application])
  return (
    <div className="flex flex-col gap-6">
      <Header
        application={application}
        drawer={drawer}
        onDrawer={setDrawer}
        onWriteEmail={() => {
          isWriting.current = true
          // Now, because nothing in a hidden tab can get the focus.
          flushSync(() => setTab('emails'))
          goToComposer(composer)
        }}
      />
      <div className="grid items-start gap-x-12 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0">
          <Section
            title="Details"
            action={
              <Link
                to="/dashboard/candidates/$candidateId"
                params={{ candidateId: application.candidate.id }}
                className="font-semibold text-link hover:text-primary"
              >
                {application.canEditDetails
                  ? 'Edit details and see all applications'
                  : 'See all applications'}
              </Link>
            }
          >
            <CandidateDetails candidate={application.candidate} />
          </Section>
          <Answers application={application} />
          <Resume application={application} />
        </div>
        <div className="min-w-0 border-t-[1.5px] border-foreground xl:border-t-0">
          <Reviews application={application} onOpen={setDrawer} />
          <Interviews application={application} />
          <Timeline
            {...{ application, loadOlder, tab, setTab, composer }}
            arrived={arrived}
          />
        </div>
      </div>
    </div>
  )
}

function Header({
  application,
  drawer,
  onDrawer,
  onWriteEmail,
}: {
  application: ApplicationDetails
  drawer?: OpenedStage
  onDrawer: (opened?: OpenedStage) => void
  onWriteEmail: () => void
}) {
  const { id, candidate, job, others, stages, status, stageId, canWork } =
    application
  const run = useAction(jobsKey)
  const hydrated = useHydrated()
  const timeZone = useTimeZone()
  /** The button that asked to reject, here or in the drawer. */
  const [rejecting, setRejecting] = useState<RefObject<HTMLElement | null>>()
  const isRejecting = useRef(false)
  useEffect(() => {
    isRejecting.current = rejecting !== undefined
  }, [rejecting])
  const [choosing, setChoosing] = useState(false)
  const rejectButton = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const open = status === 'active' || status === 'hired'
  // Or the stage menu would open by itself when it comes back.
  if (choosing && !(open && canWork)) setChoosing(false)
  const at = stages.findIndex((stage) => stage.id === stageId)
  const current = stages[at]
  const added = application.timeline.some(
    ({ type, data }) =>
      type === 'applied' && arrival(data).origin === 'sourced',
  )
  const arrived = (zone: string) =>
    `${added ? 'Added' : 'Applied'} ${formatDate(application.appliedAt, zone)}, ${application.source}`

  /** Reloads the page after a change and says how it went. */
  const report = async (
    saved: ReturnType<typeof changeApplication>,
    done: string,
  ) => {
    setBusy(true)
    const worked = await run(
      () => saved,
      ({ automatic }) => withAutomaticEmails(done, automatic),
    )
    setBusy(false)
    return worked
  }
  const change = (what: ApplicationChange, done: string) => {
    // Another reason cancels no email.
    if (what.action !== 'change_reason') closeMovedBack()
    return report(changeApplication(id, what), done)
  }
  const moveTo = (stage: { id: string; name: string }) =>
    change({ action: 'move', stageId: stage.id }, `Moved to ${stage.name}`)
  const hired = stages.find((stage) => stage.kind === 'hired')

  // The button that brings someone back goes away, and the focus with it. So do
  // "Mark hired", "Mark withdrawn", and "Reject…" just after its dialog gave it
  // the focus.
  const stageMenu = useRef<HTMLButtonElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  /** How the stage menu gets the focus. */
  const toStageMenu = useRef<FocusOptions>(undefined)
  const ending = useRef(false)
  /** What gets the focus after the drawer, if not what opened it. */
  const focusNext = useRef<HTMLElement>(null)
  useEffect(() => {
    // Someone can be somewhere else by now.
    if (document.activeElement === document.body) {
      if (toStageMenu.current && open)
        stageMenu.current?.focus(toStageMenu.current)
      if (ending.current && !open) title.current?.focus({ preventScroll: true })
    }
    toStageMenu.current = undefined
    ending.current = false
  }, [status, open])
  const stopRejecting = () => {
    ending.current = true
    setRejecting(undefined)
  }
  useBackCloses(drawer !== undefined)
  const bringBack = async (focus: FocusOptions) => {
    toStageMenu.current = focus
    const worked = await change({ action: 'restore' }, 'Back in the pipeline')
    if (!worked) toStageMenu.current = undefined
  }

  return (
    <>
      <PersonHeader
        back={
          <div className="flex items-start justify-between gap-4">
            <Link
              to="/dashboard/jobs/$jobId/applicants"
              params={{ jobId: job.id }}
              className={`min-w-0 ${backLinkClass}`}
            >
              <BackIcon />
              <span className="min-w-0 break-words">{job.title}</span>
            </Link>
            <CandidateStepper applicationId={id} />
          </div>
        }
        candidateId={candidate.id}
        nameRef={title}
        name={
          status === 'rejected' ? (
            <s>{candidate.fullName}</s>
          ) : (
            candidate.fullName
          )
        }
        meta={
          <>
            {(!open || !canWork) && current && (
              <span className="flex min-w-0 items-center gap-2 text-foreground">
                <StageDot kind={current.kind} position={at} />
                <span className="min-w-0 wrap-anywhere">
                  {open ? <span className="sr-only">Stage: </span> : 'Was in '}
                  {current.name}
                </span>
              </span>
            )}
            {status !== 'rejected' && <StatusBadge status={status} />}
            <span className="grid min-w-0 wrap-anywhere *:[grid-area:1/1]">
              <span>{arrived(timeZone)}</span>
              <RoomForAnyDay text={arrived} />
            </span>
          </>
        }
        tags={
          <PersonTags
            candidateId={candidate.id}
            name={candidate.fullName}
            tags={application.tags}
            canTag={application.canTag}
          >
            {application.canTag && (
              <PoolButton
                candidateId={candidate.id}
                name={candidate.fullName}
                pool={application.pool}
              />
            )}
            <AddToJob
              candidateId={candidate.id}
              applicationId={id}
              name={candidate.fullName}
              canAdd={application.canAddToJob}
              jobIds={[job.id, ...others.map(({ jobId }) => jobId)]}
              hasResume={application.resume !== null}
            />
          </PersonTags>
        }
        actions={
          canWork && (
            <>
              {open && (
                <Select
                  value={stageId}
                  open={choosing}
                  onOpenChange={(next) => setChoosing(next && !busy)}
                  onValueChange={(value) => {
                    const stage = stages.find((row) => row.id === value)
                    if (stage) void moveTo(stage)
                  }}
                >
                  <SelectTrigger
                    ref={stageMenu}
                    aria-label="Stage"
                    aria-disabled={busy}
                    className={`max-w-full min-w-44 rounded-full font-semibold ${whileBusy}`}
                    savesAtOnce
                  >
                    <SelectValue>
                      {current && (
                        <>
                          <StageDot kind={current.kind} position={at} />
                          <span className="truncate">{current.name}</span>
                        </>
                      )}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent className="max-w-[calc(100vw-3rem)]">
                    {stages.map((stage, position) => (
                      <SelectItem
                        key={stage.id}
                        value={stage.id}
                        className="py-1.5"
                      >
                        <StageDot kind={stage.kind} position={position} />
                        <span className="min-w-0 wrap-anywhere">
                          {stage.name}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {!job.isSample && (
                <Button
                  variant="outline"
                  // Before the page is ready, a press would be lost.
                  disabled={!hydrated}
                  onClick={onWriteEmail}
                >
                  Send email
                </Button>
              )}
              {open ? (
                <>
                  <Button
                    variant="outline"
                    disabled={!hydrated}
                    aria-disabled={busy}
                    className={whileBusy}
                    onClick={async () => {
                      if (busy) return
                      ending.current = true
                      const worked = await change(
                        { action: 'withdraw' },
                        'Marked as withdrawn',
                      )
                      if (!worked) ending.current = false
                    }}
                  >
                    Mark withdrawn
                  </Button>
                  <Button
                    ref={rejectButton}
                    variant="destructive-outline"
                    disabled={!hydrated}
                    aria-disabled={busy}
                    className={whileBusy}
                    onClick={() => {
                      if (!busy) setRejecting(rejectButton)
                    }}
                  >
                    Reject…
                  </Button>
                  {hired && status === 'active' && (
                    <Button
                      disabled={!hydrated}
                      aria-disabled={busy}
                      className={whileBusy}
                      onClick={async () => {
                        if (busy) return
                        toStageMenu.current = { preventScroll: true }
                        if (!(await moveTo(hired)))
                          toStageMenu.current = undefined
                      }}
                    >
                      Mark hired
                    </Button>
                  )}
                </>
              ) : (
                status === 'withdrawn' && (
                  <Button
                    disabled={!hydrated}
                    aria-disabled={busy}
                    className={whileBusy}
                    onClick={() => {
                      if (!busy) void bringBack({ preventScroll: true })
                    }}
                  >
                    Undo withdrawal
                  </Button>
                )
              )}
            </>
          )
        }
      />
      {status === 'rejected' && (
        <RejectionBanner
          rejection={application.rejection}
          canChange={canWork}
          busy={busy}
          onReason={(reasonId) =>
            change(
              { action: 'change_reason', reasonId },
              reasonId ? 'Reason saved' : 'Reason removed',
            )
          }
          onRequalify={() => bringBack({})}
        />
      )}
      {others.length > 0 && (
        <p className="rounded-2xl bg-tint px-5 py-3.5 leading-normal wrap-anywhere">
          Also applied to{' '}
          {others.map((other, index) => (
            <Fragment key={other.id}>
              {index > 0 && ', '}
              <Link
                to="/dashboard/applications/$applicationId"
                params={{ applicationId: other.id }}
                className="font-semibold text-link underline underline-offset-2 hover:text-primary"
              >
                {other.jobTitle}
              </Link>
            </Fragment>
          ))}
        </p>
      )}
      <StageRow application={application} onOpen={onDrawer} />
      {drawer && (
        <StageDrawer
          application={application}
          opened={drawer}
          busy={busy}
          focusNext={focusNext}
          onMove={moveTo}
          onReject={setRejecting}
          onClose={() => onDrawer(undefined)}
        />
      )}
      {canWork && rejecting && (
        <RejectDialog
          who={candidate.fullName}
          canEmail={!job.isSample}
          returnFocus={rejecting}
          otherwiseFocus={title}
          onReject={async (what) => {
            setBusy(true)
            closeMovedBack()
            const saved = changeApplication(id, what)
            try {
              await saved
            } catch (error) {
              setBusy(false)
              throw error
            }
            // The drawer goes with the dialog. Not when someone closed that one
            // meanwhile, and can be writing in the drawer again.
            if (drawer && isRejecting.current) {
              focusNext.current = title.current
              onDrawer(undefined)
            }
            // "Reject…" goes away, so the name gets the focus at once. Now, or the
            // dialog closes before it knows.
            if (!drawer)
              flushSync(() => setRejecting((from) => from && { current: null }))
            void report(saved, 'Rejected')
          }}
          onClose={stopRejecting}
        />
      )}
    </>
  )
}

/** Says that someone was rejected and why, with a way to change either for who
 * may do that. */
function RejectionBanner({
  rejection: { reasonId, reason, details },
  canChange,
  busy,
  onReason,
  onRequalify,
}: {
  rejection: ApplicationDetails['rejection']
  canChange: boolean
  busy: boolean
  /** Empty for no reason. */
  onReason: (reasonId: string) => void
  onRequalify: () => void
}) {
  const hydrated = useHydrated()
  const { data: reasons, error } = useQuery(rejectionReasonsQuery)
  const [choosing, setChoosing] = useState(false)
  const choices = [
    { id: '', name: 'No reason' },
    ...(reasons?.filter((row) => !row.archived) ?? []),
  ]
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-2xl bg-ended px-5 py-3.5">
      <div className="flex min-w-0 flex-[1_1_240px] flex-wrap items-center gap-x-3.5 gap-y-2">
        <strong className="text-lg font-bold">Rejected</strong>
        {canChange ? (
          <DropdownMenu
            modal={false}
            open={choosing}
            onOpenChange={(next) => setChoosing(next && !busy)}
          >
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                aria-label={reason ? `Rejection reason: ${reason}` : undefined}
                aria-disabled={busy}
                className={`h-auto min-h-11 max-w-full shrink rounded-3xl py-1.5 text-left whitespace-normal ${whileBusy}`}
              >
                <span className="min-w-0 wrap-anywhere">
                  {reason ?? 'Add reason'}
                </span>
                <ChevronDown aria-hidden className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="max-w-[min(24rem,var(--radix-dropdown-menu-content-available-width))]"
            >
              {choices.map(({ id, name }) => {
                const current = id === (reasonId ?? '')
                return (
                  <DropdownMenuItem
                    key={id}
                    onSelect={() => {
                      if (!current) onReason(id)
                    }}
                  >
                    <span className="min-w-0 wrap-anywhere">{name}</span>
                    {current && (
                      <Check className="ml-auto" aria-label="Current" />
                    )}
                  </DropdownMenuItem>
                )
              })}
              {!reasons && (
                <DropdownMenuItem
                  disabled
                  className="data-[disabled]:opacity-100"
                >
                  {whyNotLoaded(error, 'The reasons could not be loaded.') ??
                    'Loading the reasons…'}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          reason && <span className="min-w-0 wrap-anywhere">{reason}</span>
        )}
        {details && (
          <p className="min-w-0 leading-normal wrap-anywhere whitespace-pre-line">
            {details}
          </p>
        )}
      </div>
      {canChange && (
        <Button
          size="sm"
          // Before the page is ready, a press would be lost.
          disabled={!hydrated}
          aria-disabled={busy}
          className={whileBusy}
          onClick={() => {
            if (!busy) onRequalify()
          }}
        >
          Re-qualify
        </Button>
      )}
    </div>
  )
}

function Answers({
  application: { answers, coverLetter },
}: {
  application: ApplicationDetails
}) {
  if (answers.length === 0 && !coverLetter) return null
  return (
    <Section title="Answers">
      <dl className="grid gap-5">
        {[
          ...answers,
          ...(coverLetter
            ? [
                {
                  id: 'cover-letter',
                  question: 'Cover letter',
                  value: coverLetter,
                },
              ]
            : []),
        ].map(({ id, question, value }) => (
          <div key={id} className="grid gap-1">
            <dt className="font-semibold wrap-anywhere">{question}</dt>
            <dd className="leading-normal wrap-anywhere whitespace-pre-line">
              <TextOrLink text={value} />
            </dd>
          </div>
        ))}
      </dl>
    </Section>
  )
}

function Resume({
  application: { resume, candidate },
}: {
  application: ApplicationDetails
}) {
  return (
    <Section title="Resume">
      {resume ? (
        <>
          <a
            href={`/api/files/${resume.id}`}
            // Or the browser asks about unsaved changes, as if this left the page.
            download
            className="flex items-center gap-2 self-start font-semibold break-all text-link hover:text-primary"
          >
            <DownloadIcon />
            Download {resume.name}
          </a>
          {resume.mimeType === resumeTypes.pdf && (
            <iframe
              src={`/api/files/${resume.id}?inline`}
              title={`Resume of ${candidate.fullName}`}
              className="h-[80svh] w-full rounded-2xl border border-border bg-tint"
            />
          )}
        </>
      ) : (
        <p className="text-muted-foreground">This candidate has no resume.</p>
      )}
    </Section>
  )
}

// On a phone, the row has room for the number of new emails too.
const timelineTab = `${tabLink.className} max-sm:px-3 data-[state=active]:font-bold data-[state=active]:text-foreground data-[state=active]:shadow-[inset_0_-3px_0_var(--primary)]`

/** Shows the oldest unread email, if there is one, with the button for older
 * ones when that is right above it and has unread ones. Returns the email if
 * that moved the page. */
function goToFirstUnread({ emails, mailbox }: ApplicationDetails) {
  const first = emails.filter((email) => email.isUnread).at(-1)
  const element = first && document.getElementById(first.id)
  if (!element) return undefined
  const list = element.parentElement
  const start =
    (notLoaded(mailbox, emails).unread > 0 &&
      list?.firstElementChild === element &&
      list.parentElement) ||
    element
  if (isOnScreen(element) && start.getBoundingClientRect().top >= 0)
    return undefined
  start.scrollIntoView()
  return element
}

/** Marks received emails as read once they have been on the screen. */
function useReadEmails(application: ApplicationDetails, isOpen: boolean) {
  const queryClient = useQueryClient()
  const applicationId = application.id
  const asked = useRef(new Set<string>())
  const unread = application.emails
    .filter((email) => email.isUnread)
    .map(({ id }) => id)
    .join()
  useEffect(() => {
    if (!isOpen || !unread) return
    const read = async (emailIds: string[]) => {
      emailIds.forEach((id) => asked.current.add(id))
      try {
        await markEmailsRead({ data: { applicationId, emailIds } })
      } catch {
        // They stay unread, and nobody has to do anything about that.
        emailIds.forEach((id) => asked.current.delete(id))
        return
      }
      showAsRead(queryClient, applicationId, emailIds)
    }
    // Says nothing while the browser tab is not visible.
    const observe = (options: { threshold?: number; rootMargin?: string }) => {
      const { threshold = 0 } = options
      const observer = new IntersectionObserver((entries) => {
        const seen = entries
          .filter(
            (entry) =>
              entry.isIntersecting && entry.intersectionRatio >= threshold,
          )
          .map((entry) => entry.target.id)
          .filter((id) => !asked.current.has(id))
        if (seen.length > 0) void read(seen)
      }, options)
      for (const id of unread.split(',')) {
        const element = document.getElementById(id)
        if (element) observer.observe(element)
      }
      return observer
    }
    let observers: IntersectionObserver[] = []
    const stop = () => observers.forEach((observer) => observer.disconnect())
    const start = () => {
      stop()
      observers = [
        // Half of the email.
        observe({ threshold: 0.5 }),
        // The middle of the screen: one that is taller than the screen, and
        // fills half of it, is there.
        observe({ rootMargin: '-50% 0px' }),
      ]
    }
    start()
    // Back in the browser tab, it looks again for those that failed.
    document.addEventListener('visibilitychange', start)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', start)
    }
  }, [applicationId, isOpen, unread, queryClient])
}

function Timeline({
  application,
  loadOlder,
  tab,
  setTab,
  composer,
  arrived,
}: {
  application: ApplicationDetails
  loadOlder: LoadOlder
  tab: string
  setTab: (tab: string) => void
  composer: RefObject<HTMLFormElement | null>
  /** Not while the page still has to go to the emails. */
  arrived: boolean
}) {
  const { timeline, emails, mailbox, candidate, canWork, job } = application
  const { unread } = mailbox
  const older = notLoaded(mailbox, emails)
  const oldest = oldestEmail(emails, application.id)
  const activity = useRef<HTMLOListElement>(null)
  useReadEmails(application, tab === 'emails' && arrived)
  // Not for "Send email", which opens the tab to write.
  const pressed = useRef(false)
  useLayoutEffect(() => {
    const email =
      pressed.current && tab === 'emails' && goToFirstUnread(application)
    pressed.current = false
    // With the arrow keys, the focus is on the tab.
    const { activeElement } = document
    if (
      email &&
      activeElement instanceof HTMLElement &&
      activeElement.matches('[role=tab]') &&
      !isOnScreen(activeElement)
    )
      email.focus({ preventScroll: true })
  }, [tab, application])
  // A new key starts the next email.
  const [sent, setSent] = useState(0)
  // Kept here, or it would go away with what was typed when the email goes.
  const [editing, setEditing] = useState<{
    email: Email
    button: HTMLElement
  }>()
  const isScheduled = (email: Email) => email.status === 'scheduled'
  const entries = [
    ...emails.filter(isScheduled),
    ...[...timeline, ...emails.filter((email) => !isScheduled(email))].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    ),
  ]
  return (
    // The link in emails about an answer goes here.
    <Section id="timeline" title="Timeline">
      <Tabs.Root
        value={tab}
        onValueChange={(next) => {
          pressed.current = true
          setTab(next)
        }}
        // As tall as the screen, because this can be the end of the page.
        // Otherwise opening a shorter tab moves the tabs.
        className="grid min-h-lvh content-start gap-5"
      >
        <Tabs.List
          aria-label="Timeline"
          className={`font-heading max-sm:gap-0 ${tabRow}`}
        >
          <Tabs.Trigger value="activity" className={timelineTab}>
            Activity
          </Tabs.Trigger>
          <Tabs.Trigger value="notes" className={timelineTab}>
            Notes
          </Tabs.Trigger>
          <Tabs.Trigger value="emails" className={timelineTab}>
            Emails
            {unread > 0 && (
              <>
                {' '}
                <Badge className="ml-2 max-sm:ml-1 max-sm:px-2">
                  {unread} new
                </Badge>
              </>
            )}
          </Tabs.Trigger>
        </Tabs.List>
        {/* Hidden at once, or it is still above the emails when the page goes to
            the first unread one. */}
        <Tabs.Content
          value="activity"
          className="grid grid-cols-1 gap-5 data-[state=inactive]:hidden"
        >
          <Entries
            list={activity}
            entries={entries}
            candidate={candidate.fullName}
          />
          {oldest && older.count > 0 && (
            <div className="grid grid-cols-1 gap-3">
              <p className="text-muted-foreground">
                Older emails are not in this list yet.
              </p>
              <OlderEmailsButton
                list={activity}
                goThere
                count={older.count}
                unread={older.unread}
                onPress={() => loadOlder(oldest)}
              />
            </div>
          )}
        </Tabs.Content>
        {/* Always there, so that unsaved text survives. */}
        <Tabs.Content
          value="notes"
          forceMount
          className="data-[state=inactive]:hidden"
        >
          <Notes application={application} />
        </Tabs.Content>
        <Tabs.Content
          value="emails"
          forceMount
          className="grid grid-cols-1 gap-5 data-[state=inactive]:hidden"
        >
          {emails.length > 0 ? (
            <Conversation
              emails={emails}
              mailbox={mailbox}
              loadOlder={loadOlder}
              candidateEmail={candidate.email}
              scheduledButtons={(email) =>
                canWork && (
                  <ScheduledButtons
                    applicationId={application.id}
                    emailId={email.id}
                    onEdit={
                      email.isAutomatic
                        ? undefined
                        : (button) => setEditing({ email, button })
                    }
                  />
                )
              }
            />
          ) : (
            <p className="text-muted-foreground">
              {!canWork
                ? 'Your role on this job does not include reading emails.'
                : job.isSample
                  ? 'Sample candidates never get emails.'
                  : 'No emails yet.'}
            </p>
          )}
          {canWork && !job.isSample && (
            <div className="grid grid-cols-1 gap-3">
              <OlderUnreadNote unread={older.unread} form={composer} />
              <EmailComposer
                key={sent}
                application={application}
                form={composer}
                afterSending={sent > 0}
                onSent={() => setSent(sent + 1)}
              />
            </div>
          )}
        </Tabs.Content>
      </Tabs.Root>
      {canWork && editing && (
        <EditEmailDialog
          application={application}
          email={editing.email}
          returnFocus={editing.button}
          onClose={() => setEditing(undefined)}
        />
      )}
    </Section>
  )
}

type Activity = ApplicationDetails['timeline'][number]

const activityIcons = {
  applied: UserPlus,
  moved: ArrowRight,
  rejected: CircleX,
  withdrawn: LogOut,
  restored: Undo2,
  reason_changed: Tag,
  note_added: NotebookPen,
  review_submitted: Star,
  reviews_opened: Eye,
  reviews_downloaded: Download,
  interview_scheduled: CalendarPlus,
  interview_changed: CalendarClock,
  interview_completed: CalendarCheck,
  interview_canceled: CalendarX,
  interview_accepted: ThumbsUp,
  interview_declined: ThumbsDown,
} satisfies Record<Activity['type'], unknown>

function Entries({
  list,
  entries,
  candidate,
}: {
  list: RefObject<HTMLOListElement | null>
  entries: (Activity | Email)[]
  candidate: string
}) {
  return (
    <ol ref={list} className="grid gap-5">
      {entries.map((entry) => {
        const Icon =
          'subject' in entry
            ? entry.direction === 'in'
              ? Mail
              : Send
            : activityIcons[entry.type]
        return (
          <li key={entry.id} tabIndex={-1} className="flex scroll-my-3 gap-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-tint-strong text-link">
              <Icon className="size-[18px]" />
            </span>
            <div className="grid min-w-0 grow gap-0.5 pt-1">
              {'subject' in entry ? (
                <EmailEntry email={entry} />
              ) : (
                <p className="wrap-anywhere">{describe(entry, candidate)}</p>
              )}
              <p className="text-sm text-muted-foreground">
                <LocalTime
                  at={'subject' in entry ? timeOf(entry) : entry.createdAt}
                />
              </p>
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/** Who wrote a received email. They choose the name, so it must not hide or turn
 * around the real address. */
function Correspondent({ email: { fromName, fromAddress } }: { email: Email }) {
  return fromName ? (
    <>
      Email from <bdi>{fromName}</bdi> (<bdi>{fromAddress}</bdi>)
    </>
  ) : (
    <>
      Email from <bdi>{fromAddress}</bdi>
    </>
  )
}

function EmailEntry({ email }: { email: Email }) {
  const what =
    email.unsentReason === 'daily_limit'
      ? 'wrote'
      : isUnsent(email.status)
        ? 'scheduled'
        : 'sent'
  return (
    <p className="wrap-anywhere">
      {email.direction === 'in' ? (
        <Correspondent email={email} />
      ) : email.isAutomatic ? (
        automaticEmailText(email)
      ) : email.sendAs ? (
        `${personName(email.sender)} ${what} an email as ${email.sendAs}`
      ) : email.sender ? (
        `${email.sender} ${what} an email`
      ) : (
        'Automatic email'
      )}
      : {email.subject || '(no subject)'} <EmailStatus email={email} />
    </p>
  )
}

/** What happened, as a sentence. */
function describe(
  { type, data, actor }: Activity,
  candidate: string,
): ReactNode {
  const who = personName(actor)
  const time = data.startsAt && <LocalTime at={new Date(data.startsAt)} />
  switch (type) {
    case 'applied': {
      const { origin, source } = arrival(data)
      return origin === 'sourced'
        ? `${who} added ${candidate} (${source})`
        : `${candidate} applied (${source})`
    }
    case 'moved':
      return `${who} moved ${candidate} from ${data.from?.name} to ${data.to?.name}`
    case 'rejected':
      return `${who} rejected ${candidate}${data.reason ? `: ${data.reason}` : ''}`
    case 'withdrawn':
      return `${who} marked the application as withdrawn`
    case 'restored':
      return `${who} put ${candidate} back in the pipeline`
    case 'reason_changed':
      return data.reason
        ? `${who} set the rejection reason to ${data.reason}`
        : `${who} removed the rejection reason`
    case 'note_added':
      return `${who} added a note`
    case 'review_submitted':
      return `${who} submitted a review for ${data.stage}`
    case 'reviews_opened':
      return `${who} skipped their own review and opened the reviews for ${data.stage}`
    case 'reviews_downloaded':
      return `${who} downloaded the candidate's data, with the reviews for ${data.stage}`
    case 'interview_scheduled':
      return (
        <>
          {who} scheduled an interview for {time}
        </>
      )
    case 'interview_changed':
      return (
        <>
          {who} changed the interview, now {time}
        </>
      )
    case 'interview_completed':
      return (
        <>
          {who} completed the interview of {time}
        </>
      )
    case 'interview_canceled':
      return (
        <>
          {who} canceled the interview of {time}
        </>
      )
    case 'interview_accepted':
      return (
        <>
          {candidate} accepted the interview of {time}
        </>
      )
    case 'interview_declined':
      return (
        <>
          {candidate} declined the interview of {time}
        </>
      )
  }
}
