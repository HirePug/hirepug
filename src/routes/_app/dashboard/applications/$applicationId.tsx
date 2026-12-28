import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import { Link, createFileRoute, useLocation } from '@tanstack/react-router'
import {
  ArrowRight,
  CalendarCheck,
  CalendarClock,
  CalendarPlus,
  CalendarX,
  Check,
  ChevronDown,
  CircleX,
  LogOut,
  Mail,
  NotebookPen,
  Send,
  Star,
  Tag,
  Undo2,
  UserPlus,
} from 'lucide-react'
import { Tabs } from 'radix-ui'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { flushSync } from 'react-dom'
import { z } from 'zod'
import { useAction } from '#/components/actions.tsx'
import { StatusBadge } from '#/components/application-table.tsx'
import { CandidateDetails } from '#/components/candidate-form.tsx'
import {
  CandidateStepper,
  useUnsavedQuestion,
} from '#/components/candidate-stepper.tsx'
import { Conversation, EmailStatus } from '#/components/conversation.tsx'
import { EmailComposer, goToComposer } from '#/components/email-composer.tsx'
import { Evaluations, Notes, personName } from '#/components/feedback.tsx'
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
import { StageDot } from '#/components/stage-dot.tsx'
import { LocalTime, formatDate, useTimeZone } from '#/components/time.tsx'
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
import {
  applicationQuery,
  changeApplication,
  markEmailsRead,
  showAsRead,
} from '#/lib/functions/applications.ts'
import type {
  ApplicationChange,
  ApplicationDetails,
} from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { rejectionReasonsQuery } from '#/lib/functions/rejection-reasons.ts'

export const Route = createFileRoute(
  '/_app/dashboard/applications/$applicationId',
)({
  validateSearch: z.object({
    /** The tab of the timeline to start with. */
    tab: z.enum(['emails']).optional().catch(undefined),
  }),
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(applicationQuery(params.applicationId)),
  head: ({ loaderData, match }) => ({
    meta: [
      {
        title:
          match.status === 'notFound'
            ? notFoundTitle
            : loaderData
              ? `${loaderData.candidate.fullName}, ${loaderData.job.title} · HirePug`
              : 'Application · HirePug',
      },
    ],
  }),
  component: Application,
  notFoundComponent: NotFoundPart,
})

function Application() {
  const { applicationId } = Route.useParams()
  const { data: application } = useSuspenseQuery(
    applicationQuery(applicationId),
  )
  useUnsavedQuestion()
  // A new key empties the forms when going to another application.
  return <ApplicationParts key={applicationId} application={application} />
}

function ApplicationParts({
  application,
}: {
  application: ApplicationDetails
}) {
  const search = Route.useSearch()
  const [tab, setTab] = useState<string>(search.tab ?? 'activity')
  const composer = useRef<HTMLFormElement>(null)
  // A link to the emails loses its #timeline when someone has to sign in first.
  // They would be at the top of the page, with the emails out of sight.
  const navigate = Route.useNavigate()
  // Both from `location`, which is already the next page while that one loads.
  const lostHash = useLocation({
    select: (location) => location.search.tab === 'emails' && !location.hash,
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
  return (
    <div className="flex flex-col gap-6">
      <Header
        application={application}
        onWriteEmail={() => {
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
          <Evaluations application={application} />
          <Interviews application={application} />
          <Timeline
            {...{ application, tab, setTab, composer }}
            inSight={!lostHash}
          />
        </div>
      </div>
    </div>
  )
}

// Not disabled while saving, which would lose the focus.
const whileBusy = 'transition aria-disabled:opacity-50 aria-disabled:delay-300'

function Header({
  application,
  onWriteEmail,
}: {
  application: ApplicationDetails
  onWriteEmail: () => void
}) {
  const { id, candidate, job, stages, status, stageId, canWork } = application
  const run = useAction(jobsKey)
  const timeZone = useTimeZone()
  const [rejecting, setRejecting] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const rejectButton = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const open = status === 'active' || status === 'hired'
  // Or the stage menu would open by itself when it comes back.
  if (choosing && !(open && canWork)) setChoosing(false)
  const at = stages.findIndex((stage) => stage.id === stageId)
  const current = stages[at]
  const applied = (zone: string) =>
    `Applied ${formatDate(application.appliedAt, zone)}, ${application.source}`

  const change = async (
    what: ApplicationChange,
    done: string,
    /** Runs before the page has reloaded. */
    onSaved?: () => void,
  ) => {
    setBusy(true)
    const worked = await run(async () => {
      await changeApplication(id, what)
      onSaved?.()
    }, done)
    setBusy(false)
    return worked
  }
  const moveTo = (stage: { id: string; name: string }) =>
    change({ action: 'move', stageId: stage.id }, `Moved to ${stage.name}`)
  const hired = stages.find((stage) => stage.kind === 'hired')

  // The button that brings someone back goes away, and the focus with it.
  const stageMenu = useRef<HTMLButtonElement>(null)
  const requalified = useRef(false)
  useEffect(() => {
    if (requalified.current && open) stageMenu.current?.focus()
    requalified.current = false
  }, [open])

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
              <span>{applied(timeZone)}</span>
              {/* As large as on any day it can be in the world, so that nothing
                  moves when the browser fills in the viewer's. */}
              {['Etc/GMT+12', 'UTC', 'Etc/GMT-14'].map((zone) => (
                <span
                  key={zone}
                  aria-hidden
                  data-text={applied(zone)}
                  className="invisible before:content-[attr(data-text)]"
                />
              ))}
            </span>
          </>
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
                <Button variant="outline" onClick={onWriteEmail}>
                  Send email
                </Button>
              )}
              {open ? (
                <>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      change({ action: 'withdraw' }, 'Marked as withdrawn')
                    }
                  >
                    Mark withdrawn
                  </Button>
                  <Button
                    ref={rejectButton}
                    variant="destructive-outline"
                    disabled={busy}
                    onClick={() => setRejecting(true)}
                  >
                    Reject…
                  </Button>
                  {hired && status === 'active' && (
                    <Button disabled={busy} onClick={() => moveTo(hired)}>
                      Mark hired
                    </Button>
                  )}
                </>
              ) : (
                status === 'withdrawn' && (
                  <Button
                    disabled={busy}
                    onClick={() =>
                      change({ action: 'restore' }, 'Back in the pipeline')
                    }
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
          onRequalify={async () => {
            requalified.current = true
            const worked = await change(
              { action: 'restore' },
              'Back in the pipeline',
            )
            if (!worked) requalified.current = false
          }}
        />
      )}
      {canWork && rejecting && (
        <RejectDialog
          who={candidate.fullName}
          canEmail={!job.isSample}
          returnFocus={rejectButton}
          onReject={(what) =>
            change(what, 'Rejected', () => setRejecting(false))
          }
          onClose={() => setRejecting(false)}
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
  const { data: reasons, isError } = useQuery(rejectionReasonsQuery)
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
                  {isError
                    ? 'The reasons could not be loaded.'
                    : 'Loading the reasons…'}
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
const timelineTab = `${tabLink.className} max-sm:px-3 focus-visible:-outline-offset-3 data-[state=active]:font-bold data-[state=active]:text-foreground data-[state=active]:shadow-[inset_0_-3px_0_var(--primary)]`

/** Marks received emails as read while someone looks at them. Only those that
 * the page has: later ones stay unread until it has them too. */
function useReadEmails(application: ApplicationDetails, isOpen: boolean) {
  const queryClient = useQueryClient()
  const applicationId = application.id
  const unread = application.emails
    .filter((email) => email.isUnread)
    .map(({ id }) => id)
    .join()
  useEffect(() => {
    if (!isOpen || !unread) return
    const read = async () => {
      if (document.visibilityState !== 'visible') return
      const emailIds = unread.split(',')
      try {
        await markEmailsRead({ data: { applicationId, emailIds } })
      } catch {
        // They stay unread, and nobody has to do anything about that.
        return
      }
      showAsRead(queryClient, applicationId, emailIds)
    }
    void read()
    document.addEventListener('visibilitychange', read)
    return () => document.removeEventListener('visibilitychange', read)
  }, [applicationId, isOpen, unread, queryClient])
}

function Timeline({
  application,
  tab,
  setTab,
  composer,
  inSight,
}: {
  application: ApplicationDetails
  tab: string
  setTab: (tab: string) => void
  composer: RefObject<HTMLFormElement | null>
  /** Not while the page still has to go to the emails. */
  inSight: boolean
}) {
  const { timeline, emails, candidate, canWork, job } = application
  const unread = emails.filter((email) => email.isUnread).length
  useReadEmails(application, tab === 'emails' && inSight)
  // A new key starts the next email.
  const [sent, setSent] = useState(0)
  const entries = [...timeline, ...emails].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  )
  return (
    // The link in emails about an answer goes here.
    <Section id="timeline" title="Timeline">
      <Tabs.Root
        value={tab}
        onValueChange={setTab}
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
        <Tabs.Content value="activity">
          <Entries entries={entries} candidate={candidate.fullName} />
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
            <Conversation emails={emails} candidateEmail={candidate.email} />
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
            <EmailComposer
              key={sent}
              application={application}
              form={composer}
              afterSending={sent > 0}
              onSent={() => setSent(sent + 1)}
            />
          )}
        </Tabs.Content>
      </Tabs.Root>
    </Section>
  )
}

type Activity = ApplicationDetails['timeline'][number]
type Email = ApplicationDetails['emails'][number]

const activityIcons = {
  applied: UserPlus,
  moved: ArrowRight,
  rejected: CircleX,
  withdrawn: LogOut,
  restored: Undo2,
  reason_changed: Tag,
  note_added: NotebookPen,
  evaluated: Star,
  interview_scheduled: CalendarPlus,
  interview_changed: CalendarClock,
  interview_completed: CalendarCheck,
  interview_canceled: CalendarX,
} satisfies Record<Activity['type'], unknown>

function Entries({
  entries,
  candidate,
}: {
  entries: (Activity | Email)[]
  candidate: string
}) {
  return (
    <ol className="grid gap-5">
      {entries.map((entry) => {
        const Icon =
          'subject' in entry
            ? entry.direction === 'in'
              ? Mail
              : Send
            : activityIcons[entry.type]
        return (
          <li key={entry.id} className="flex gap-3">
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
                <LocalTime at={entry.createdAt} />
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
  return (
    <p className="wrap-anywhere">
      {email.direction === 'in' ? (
        <Correspondent email={email} />
      ) : email.sender ? (
        `${email.sender} sent an email`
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
  const when = data.startsAt && <LocalTime at={new Date(data.startsAt)} />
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
    case 'evaluated':
      return `${who} saved an evaluation`
    case 'interview_scheduled':
      return (
        <>
          {who} scheduled an interview for {when}
        </>
      )
    case 'interview_changed':
      return (
        <>
          {who} changed the interview, now {when}
        </>
      )
    case 'interview_completed':
      return (
        <>
          {who} marked the interview of {when} as completed
        </>
      )
    case 'interview_canceled':
      return (
        <>
          {who} canceled the interview of {when}
        </>
      )
  }
}
