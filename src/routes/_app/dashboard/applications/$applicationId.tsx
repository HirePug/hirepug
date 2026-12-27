import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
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
  Star,
  Tag,
  Undo2,
  UserPlus,
} from 'lucide-react'
import { Tabs } from 'radix-ui'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useAction } from '#/components/actions.tsx'
import { StatusBadge } from '#/components/application-table.tsx'
import { CandidateDetails } from '#/components/candidate-form.tsx'
import {
  CandidateStepper,
  useUnsavedQuestion,
} from '#/components/candidate-stepper.tsx'
import { EmailDialog } from '#/components/email-dialog.tsx'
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
  return (
    // A new key empties the forms when going to another application.
    <div key={applicationId} className="flex flex-col gap-6">
      <Header application={application} />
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
          <Timeline application={application} />
        </div>
      </div>
    </div>
  )
}

// Not disabled while saving, which would lose the focus.
const whileBusy = 'transition aria-disabled:opacity-50 aria-disabled:delay-300'

function Header({ application }: { application: ApplicationDetails }) {
  const { id, candidate, job, stages, status, stageId, canWork } = application
  const run = useAction(jobsKey)
  const timeZone = useTimeZone()
  const [rejecting, setRejecting] = useState(false)
  const [emailing, setEmailing] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const emailButton = useRef<HTMLButtonElement>(null)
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
                <Button
                  ref={emailButton}
                  variant="outline"
                  onClick={() => setEmailing(true)}
                >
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
      {canWork && emailing && (
        <EmailDialog
          application={application}
          returnFocus={emailButton}
          onClose={() => setEmailing(false)}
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

const timelineTab = `${tabLink.className} focus-visible:-outline-offset-3 data-[state=active]:font-bold data-[state=active]:text-foreground data-[state=active]:shadow-[inset_0_-3px_0_var(--primary)]`

function Timeline({ application }: { application: ApplicationDetails }) {
  const { timeline, emails, candidate, canWork } = application
  const entries = [...timeline, ...emails].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  )
  return (
    <Section title="Timeline">
      <Tabs.Root
        defaultValue="activity"
        // As tall as the screen where this is the end of the page. Otherwise
        // opening a shorter tab moves the tabs.
        className="grid content-start gap-5 max-xl:min-h-lvh"
      >
        <Tabs.List aria-label="Timeline" className={`font-heading ${tabRow}`}>
          <Tabs.Trigger value="activity" className={timelineTab}>
            Activity
          </Tabs.Trigger>
          <Tabs.Trigger value="notes" className={timelineTab}>
            Notes
          </Tabs.Trigger>
          <Tabs.Trigger value="emails" className={timelineTab}>
            Emails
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
        <Tabs.Content value="emails">
          {emails.length > 0 ? (
            <Entries entries={emails} candidate={candidate.fullName} />
          ) : (
            <p className="text-muted-foreground">
              {canWork
                ? 'No emails yet.'
                : 'Your role on this job does not include reading emails.'}
            </p>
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
        const Icon = 'subject' in entry ? Mail : activityIcons[entry.type]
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

const emailStatuses = {
  queued: 'Sending',
  failed: 'Not delivered',
  replaced: 'Replaced by a newer email',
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
    <details>
      <summary className="cursor-pointer wrap-anywhere marker:text-link">
        {email.direction === 'in' ? (
          <Correspondent email={email} />
        ) : email.sender ? (
          `${email.sender} sent an email`
        ) : (
          'Automatic email'
        )}
        : {email.subject || '(no subject)'}{' '}
        {email.direction === 'out' && email.status !== 'sent' && (
          <Badge
            variant={email.status === 'failed' ? 'destructive' : 'secondary'}
            className="align-middle"
          >
            {emailStatuses[email.status]}
          </Badge>
        )}
      </summary>
      <p className="my-2 rounded-xl bg-tint px-4 py-3 wrap-anywhere whitespace-pre-line">
        {email.body || 'This email has no text.'}
      </p>
    </details>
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
