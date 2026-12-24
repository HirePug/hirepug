import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { useAction } from '#/components/actions.tsx'
import { StatusBadge } from '#/components/application-table.tsx'
import { CandidateDetails } from '#/components/candidate-form.tsx'
import { CandidateStepper } from '#/components/candidate-stepper.tsx'
import { EmailDialog } from '#/components/email-dialog.tsx'
import { Evaluations, Notes, personName } from '#/components/feedback.tsx'
import { Interviews } from '#/components/interviews.tsx'
import { Section, TextOrLink } from '#/components/page.tsx'
import { RejectDialog } from '#/components/reject-dialog.tsx'
import { BackIcon, DownloadIcon } from '#/components/icons.tsx'
import { PersonHeader, backLinkClass } from '#/components/person-header.tsx'
import { StageDot } from '#/components/stage-dot.tsx'
import { LocalTime, formatDate } from '#/components/time.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select.tsx'
import { applicationSources, resumeTypes } from '#/lib/application.ts'
import {
  applicationQuery,
  changeApplication,
} from '#/lib/functions/applications.ts'
import type {
  ApplicationChange,
  ApplicationDetails,
} from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'

export const Route = createFileRoute(
  '/_app/dashboard/applications/$applicationId',
)({
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(applicationQuery(params.applicationId)),
  head: ({ loaderData }) => ({
    meta: [
      {
        title: loaderData
          ? `${loaderData.candidate.fullName}, ${loaderData.job.title} · HirePug`
          : 'Application · HirePug',
      },
    ],
  }),
  component: Application,
})

function Application() {
  const { applicationId } = Route.useParams()
  const { data: application } = useSuspenseQuery(
    applicationQuery(applicationId),
  )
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
                Edit details and see all applications
              </Link>
            }
          >
            <CandidateDetails candidate={application.candidate} />
          </Section>
          <Answers application={application} />
          <Resume application={application} />
          <Notes application={application} />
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

function Header({ application }: { application: ApplicationDetails }) {
  const { id, candidate, job, stages, status, stageId } = application
  const run = useAction(jobsKey)
  const [rejecting, setRejecting] = useState(false)
  const [emailing, setEmailing] = useState(false)
  const [busy, setBusy] = useState(false)
  const open = status === 'active' || status === 'hired'
  const at = stages.findIndex((stage) => stage.id === stageId)
  const current = stages[at]

  const change = async (what: ApplicationChange, done: string) => {
    setBusy(true)
    const worked = await run(() => changeApplication(id, what), done)
    setBusy(false)
    return worked
  }
  const moveTo = (stage: { id: string; name: string }) =>
    change({ action: 'move', stageId: stage.id }, `Moved to ${stage.name}`)
  const hired = stages.find((stage) => stage.kind === 'hired')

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
        name={candidate.fullName}
        meta={
          <>
            {!open && current && (
              <span className="flex items-center gap-2 text-foreground">
                <StageDot kind={current.kind} position={at} />
                Was in {current.name}
              </span>
            )}
            <StatusBadge status={status} />
            {application.rejectedReason && (
              <span>{application.rejectedReason}</span>
            )}
            <span>
              Applied {formatDate(application.appliedAt)},{' '}
              {applicationSources[application.source]}
            </span>
          </>
        }
        actions={
          <>
            {open && (
              <Select
                value={stageId}
                onValueChange={(value) => {
                  const stage = stages.find((row) => row.id === value)
                  if (stage && !busy) void moveTo(stage)
                }}
              >
                <SelectTrigger
                  aria-label="Stage"
                  className="min-w-44 rounded-full font-semibold"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {stages.map((stage, position) => (
                    <SelectItem key={stage.id} value={stage.id}>
                      <StageDot kind={stage.kind} position={position} />
                      {stage.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Button variant="outline" onClick={() => setEmailing(true)}>
              Send email
            </Button>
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
              <Button
                disabled={busy}
                onClick={() =>
                  change({ action: 'restore' }, 'Back in the pipeline')
                }
              >
                {status === 'rejected' ? 'Undo rejection' : 'Undo withdrawal'}
              </Button>
            )}
          </>
        }
      />
      {emailing && (
        <EmailDialog
          application={application}
          onClose={() => setEmailing(false)}
        />
      )}
      {rejecting && (
        <RejectDialog
          who={candidate.fullName}
          onReject={(what) => change(what, 'Rejected')}
          onClose={() => setRejecting(false)}
        />
      )}
    </>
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
            <dt className="font-semibold">{question}</dt>
            <dd className="leading-normal break-words whitespace-pre-line">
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
            aria-label={`Download the resume of ${candidate.fullName}`}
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

function Timeline({
  application: { timeline, emails, candidate },
}: {
  application: ApplicationDetails
}) {
  const entries = [...timeline, ...emails].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  )
  return (
    <Section title="Timeline">
      <ol className="grid gap-5">
        {entries.map((entry) => (
          <li
            key={entry.id}
            className="relative grid gap-0.5 pl-6 before:absolute before:top-2 before:left-0.5 before:size-2.5 before:rounded-full before:bg-[#5694D6]"
          >
            {'subject' in entry ? (
              <EmailEntry email={entry} />
            ) : (
              <p className="break-words">
                {describe(entry, candidate.fullName)}
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              <LocalTime at={entry.createdAt} />
            </p>
          </li>
        ))}
      </ol>
    </Section>
  )
}

const emailStatuses = {
  queued: 'Sending',
  failed: 'Not delivered',
  replaced: 'Replaced by a newer email',
}

function EmailEntry({
  email,
}: {
  email: ApplicationDetails['emails'][number]
}) {
  return (
    <details>
      <summary className="cursor-pointer break-words marker:text-link">
        {email.sender ? `${email.sender} sent an email` : 'Automatic email'}:{' '}
        {email.subject}{' '}
        {email.status !== 'sent' && (
          <Badge
            variant={email.status === 'failed' ? 'destructive' : 'secondary'}
            className="align-middle"
          >
            {emailStatuses[email.status]}
          </Badge>
        )}
      </summary>
      <p className="my-2 rounded-xl bg-tint px-4 py-3 break-words whitespace-pre-line">
        {email.body}
      </p>
    </details>
  )
}

/** What happened, as a sentence. */
function describe(
  { type, data, actor }: ApplicationDetails['timeline'][number],
  candidate: string,
): ReactNode {
  const who = personName(actor)
  const when = data.startsAt && <LocalTime at={new Date(data.startsAt)} />
  switch (type) {
    case 'applied':
      return data.source === 'manual' || data.source === 'referral'
        ? `${who} added ${candidate} (${applicationSources[data.source]})`
        : `${candidate} applied (${applicationSources[data.source ?? 'careers_page']})`
    case 'moved':
      return `${who} moved ${candidate} from ${data.from?.name} to ${data.to?.name}`
    case 'rejected':
      return `${who} rejected ${candidate}${data.reason ? `: ${data.reason}` : ''}`
    case 'withdrawn':
      return `${who} marked the application as withdrawn`
    case 'restored':
      return `${who} put ${candidate} back in the pipeline`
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
