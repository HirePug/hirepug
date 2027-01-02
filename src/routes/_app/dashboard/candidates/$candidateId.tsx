import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import {
  Link,
  createFileRoute,
  useHydrated,
  useRouterState,
} from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AddToJob } from '#/components/add-to-job.tsx'
import { ConfirmButton, CopyButton } from '#/components/actions.tsx'
import { StatusBadge } from '#/components/application-table.tsx'
import {
  CandidateDetails,
  EditCandidateDialog,
} from '#/components/candidate-form.tsx'
import type { DetailsSave } from '#/components/candidate-form.tsx'
import { Conversation, useOlderEmails } from '#/components/conversation.tsx'
import type { LoadOlder } from '#/components/conversation.tsx'
import { ExportLink, useIsDownloadWaiting } from '#/components/export-link.tsx'
import { errorMessage } from '#/components/form.tsx'
import { BackIcon, DownloadIcon, WaitingIcon } from '#/components/icons.tsx'
import { NotFoundPart, Section, notFoundTitle } from '#/components/page.tsx'
import {
  PersonHeader,
  backLinkClass,
  useLeavePerson,
} from '#/components/person-header.tsx'
import { PersonTags } from '#/components/tags.tsx'
import { PoolButton } from '#/components/talent-pool.tsx'
import { StageDot } from '#/components/stage-dot.tsx'
import { formatDate, useTimeZone } from '#/components/time.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#/components/ui/table.tsx'
import { candidateQuery } from '#/lib/functions/applications.ts'
import type { getCandidate } from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { deleteCandidate } from '#/lib/functions/privacy.ts'
import { viewerQuery } from '#/lib/functions/session.ts'
import { detailsRefused } from '#/lib/jobs.ts'

export const Route = createFileRoute('/_app/dashboard/candidates/$candidateId')(
  {
    loader: ({ context, params }) =>
      context.queryClient.ensureQueryData(candidateQuery(params.candidateId)),
    head: ({ loaderData, match }) => ({
      meta: [
        {
          title:
            match.status === 'notFound'
              ? notFoundTitle
              : `${loaderData?.fullName ?? 'Candidate'} · HirePug`,
        },
      ],
    }),
    // The dialog and its save are about one person.
    remountDeps: ({ params }) => params.candidateId,
    component: Candidate,
    notFoundComponent: NotFoundPart,
  },
)

function Candidate() {
  const timeZone = useTimeZone()
  const { candidateId } = Route.useParams()
  const query = candidateQuery(candidateId)
  const { data: candidate } = useSuspenseQuery(query)
  const loadOlder = useOlderEmails(query.queryKey, candidateId)
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  // The route sets its title only when it loads, not when the name changes.
  useEffect(() => {
    document.title = `${candidate.fullName} · HirePug`
  }, [candidate.fullName])
  const [editing, setEditing] = useState(false)
  const [save, setSave] = useState<DetailsSave>()
  const count = candidate.applications.length
  const canManage = viewer?.organization?.canManage === true
  // The server does not know the browser's history. Not `location`, which is
  // already the next page while that one loads.
  const hydrated = useHydrated()
  const fromHistory = useRouterState({
    select: (state) => state.resolvedLocation?.state.fromPool,
  })
  const fromPool = hydrated && fromHistory
  const { canEdit, canTag, canWork } = candidate

  // "Edit details" goes away with the right to, and then its dialog. The focus
  // goes with them.
  const editButton = useRef<HTMLButtonElement>(null)
  const details = useRef<HTMLDivElement>(null)
  const canFocus = canEdit || editing
  const couldFocus = useRef(canFocus)
  useEffect(() => {
    if (
      couldFocus.current &&
      !canFocus &&
      document.activeElement === document.body
    )
      details.current?.focus({ preventScroll: true })
    couldFocus.current = canFocus
  }, [canFocus])

  return (
    <>
      <PersonHeader
        back={
          <Link
            to="/dashboard/candidates"
            search={fromPool ? { view: 'pool' } : undefined}
            className={backLinkClass}
          >
            <BackIcon />
            {fromPool ? 'Talent pool' : 'All candidates'}
          </Link>
        }
        candidateId={candidate.id}
        name={candidate.fullName}
        meta={
          <>
            <span className="break-all">{candidate.email}</span>
            <CopyButton
              variant="link"
              text={candidate.email}
              what="email address"
            />
            {candidate.location && <span>{candidate.location}</span>}
          </>
        }
        tags={
          <PersonTags
            candidateId={candidate.id}
            name={candidate.fullName}
            tags={candidate.tags}
            canTag={canTag}
          >
            {canTag && (
              <PoolButton
                candidateId={candidate.id}
                name={candidate.fullName}
                hasPersonalData={canManage}
                pool={candidate.pool}
              />
            )}
            <AddToJob
              candidateId={candidate.id}
              name={candidate.fullName}
              canAdd={candidate.canAddToJob}
              jobIds={candidate.applications.map(({ jobId }) => jobId)}
              hasResume={candidate.applications.some(
                ({ resumeFileId }) => resumeFileId,
              )}
            />
          </PersonTags>
        }
        actions={
          canEdit && (
            <Button
              ref={editButton}
              variant="outline"
              onClick={() => {
                if (save === 'refused') setSave(undefined)
                setEditing(true)
              }}
            >
              Edit details
            </Button>
          )
        }
      />
      <div>
        <Section title="Details" description="What your team knows about them.">
          <div
            ref={details}
            tabIndex={-1}
            className="flex flex-col gap-5 outline-none"
          >
            <CandidateDetails candidate={candidate} />
            {canWork && !canEdit && (
              <p className="max-w-[60ch] text-pretty text-muted-foreground">
                {detailsRefused}
              </p>
            )}
          </div>
        </Section>
        <Section
          title="Applications"
          // Members may not see all of them, and are not told so.
          description={
            count === 0
              ? undefined
              : canManage
                ? `In ${count} ${count === 1 ? 'job' : 'jobs'}.`
                : `${count} ${count === 1 ? 'application' : 'applications'} that you can see.`
          }
        >
          {count === 0 ? (
            <p className="text-muted-foreground">
              {canManage
                ? 'They are not in a job yet.'
                : 'No applications that you can see.'}
            </p>
          ) : (
            <Table className="min-w-[480px]">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[45%]">Job</TableHead>
                  <TableHead className="w-[30%]">Stage</TableHead>
                  <TableHead>Applied</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {candidate.applications.map((application) => (
                  <TableRow key={application.id} className="relative">
                    <th scope="row" className="py-3 pr-3 text-left">
                      <Link
                        to="/dashboard/applications/$applicationId"
                        params={{ applicationId: application.id }}
                        className="font-semibold after:absolute after:inset-0 hover:text-primary"
                      >
                        {application.jobTitle}
                      </Link>
                      {application.hasNewEmail && (
                        <Badge className="mt-1 flex">New email</Badge>
                      )}
                    </th>
                    <TableCell className="whitespace-normal">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="flex min-w-0 items-center gap-2">
                          <StageDot
                            kind={application.stageKind}
                            position={application.stagePosition}
                          />
                          {/* Only a word longer than this breaks. */}
                          <span className="max-w-64 min-w-0 break-words">
                            {application.stage}
                          </span>
                        </span>
                        {application.status !== 'active' && (
                          <StatusBadge status={application.status} />
                        )}
                      </div>
                    </TableCell>
                    {/* Room for every date, so that the title does not wrap when
                      the browser fills in the viewer's day. */}
                    <TableCell className="min-w-29">
                      {formatDate(application.appliedAt, timeZone)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Section>
        {canWork && count > 0 && (
          <Emails candidate={candidate} loadOlder={loadOlder} />
        )}
        {canManage && (
          <PersonalData id={candidateId} name={candidate.fullName} />
        )}
      </div>
      {editing && (
        <EditCandidateDialog
          candidate={candidate}
          save={save}
          onSave={setSave}
          returnFocus={editButton}
          onClose={() => setEditing(false)}
        />
      )}
    </>
  )
}

/** The emails about each application, to read. They are answered there. */
function Emails({
  candidate: { email, emails, mailboxes, applications },
  loadOlder,
}: {
  candidate: Awaited<ReturnType<typeof getCandidate>>
  loadOlder: LoadOlder
}) {
  const conversations = applications.flatMap((application) => {
    const mailbox = mailboxes[application.id]
    return mailbox
      ? {
          ...application,
          mailbox,
          emails: emails.filter((row) => row.applicationId === application.id),
        }
      : []
  })
  return (
    <Section
      title="Emails"
      description="To and from this person, for each job."
    >
      {conversations.length === 0 ? (
        <p className="text-muted-foreground">No emails yet.</p>
      ) : (
        <div className="border-t border-border">
          {conversations.map((application) => (
            <details key={application.id} className="border-b border-border">
              <summary className="min-h-11 cursor-pointer py-3 wrap-anywhere marker:text-link">
                <span className="font-semibold">{application.jobTitle}</span>{' '}
                <span className="text-muted-foreground">
                  {application.mailbox.total}{' '}
                  {application.mailbox.total === 1 ? 'email' : 'emails'}
                </span>{' '}
                {application.hasNewEmail && (
                  <Badge className="align-middle">New email</Badge>
                )}
              </summary>
              <div className="grid grid-cols-1 gap-4 pt-1 pb-5">
                <Conversation
                  emails={application.emails}
                  mailbox={application.mailbox}
                  loadOlder={loadOlder}
                  candidateEmail={email}
                />
                <Button
                  asChild
                  variant="outline"
                  size="sm"
                  className="justify-self-start"
                >
                  <Link
                    to="/dashboard/applications/$applicationId"
                    params={{ applicationId: application.id }}
                    search={{ tab: 'emails' }}
                    hash="answer"
                  >
                    Answer
                    <span className="sr-only">
                      {' '}
                      about {application.jobTitle}
                    </span>
                  </Link>
                </Button>
              </div>
            </details>
          ))}
        </div>
      )}
    </Section>
  )
}

/** For candidates who ask for their data, or ask to be forgotten. */
function PersonalData({ id, name }: { id: string; name: string }) {
  const queryClient = useQueryClient()
  const leave = useLeavePerson()
  const waiting = useIsDownloadWaiting(`candidates/${id}`)

  async function remove() {
    try {
      await deleteCandidate({ data: { candidateId: id } })
    } catch (error) {
      toast.error(errorMessage(error))
      return
    }
    // First: reloading this page's data would fail now.
    await leave(id)
    await queryClient.invalidateQueries({ queryKey: jobsKey })
    toast.success(`${name} was deleted`)
  }

  return (
    <Section
      title="Personal data"
      description="The download has everything about this person, including your team’s notes, also private ones, and reviews. If it has reviews that are still hidden from you, the timeline will say that you downloaded them. Read it before you pass it on."
    >
      <span aria-live="polite" className="sr-only">
        {waiting && 'Preparing your file…'}
      </span>
      <div className="flex flex-wrap gap-3">
        <Button asChild variant="outline">
          <ExportLink path={`candidates/${id}`}>
            {waiting ? <WaitingIcon /> : <DownloadIcon />}
            Download data
          </ExportLink>
        </Button>
        <ConfirmButton
          label="Delete candidate"
          ariaLabel={`Delete candidate ${name}`}
          title={`Delete ${name}?`}
          description="They move to Recently deleted, where owners and admins can restore them for 30 days. After that their details, applications, notes, reviews, emails and files are deleted for good. Cancel planned interviews first, so that everyone is told."
          onConfirm={remove}
        />
      </div>
    </Section>
  )
}
