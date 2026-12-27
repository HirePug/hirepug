import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ConfirmButton, CopyButton } from '#/components/actions.tsx'
import { StatusBadge } from '#/components/application-table.tsx'
import {
  CandidateDetails,
  EditCandidateDialog,
} from '#/components/candidate-form.tsx'
import { ExportLink } from '#/components/export-link.tsx'
import { errorMessage } from '#/components/form.tsx'
import { BackIcon, DownloadIcon } from '#/components/icons.tsx'
import { NotFoundPart, Section, notFoundTitle } from '#/components/page.tsx'
import { PersonHeader, backLinkClass } from '#/components/person-header.tsx'
import { StageDot } from '#/components/stage-dot.tsx'
import { formatDate, useTimeZone } from '#/components/time.tsx'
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
    component: Candidate,
    notFoundComponent: NotFoundPart,
  },
)

function Candidate() {
  const timeZone = useTimeZone()
  const { candidateId } = Route.useParams()
  const { data: candidate } = useSuspenseQuery(candidateQuery(candidateId))
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  const [editing, setEditing] = useState(false)
  const count = candidate.applications.length
  const { canEdit, canWork } = candidate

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
          <Link to="/dashboard/candidates" className={backLinkClass}>
            <BackIcon />
            All candidates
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
        actions={
          canEdit && (
            <Button
              ref={editButton}
              variant="outline"
              onClick={() => setEditing(true)}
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
            viewer?.organization?.canManage
              ? `${count} ${count === 1 ? 'job' : 'jobs'} they applied for.`
              : `${count} ${count === 1 ? 'application' : 'applications'} that you can see.`
          }
        >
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
        </Section>
        {viewer?.organization?.canManage && (
          <PersonalData id={candidateId} name={candidate.fullName} />
        )}
      </div>
      {editing && (
        <EditCandidateDialog
          candidate={candidate}
          returnFocus={editButton}
          onClose={() => setEditing(false)}
        />
      )}
    </>
  )
}

/** For candidates who ask for their data, or ask to be forgotten. */
function PersonalData({ id, name }: { id: string; name: string }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  async function remove() {
    try {
      await deleteCandidate({ data: { candidateId: id } })
    } catch (error) {
      toast.error(errorMessage(error))
      return
    }
    // Leave first: reloading this page's data would fail now.
    await navigate({ to: '/dashboard/candidates' })
    queryClient.removeQueries({ queryKey: jobsKey, type: 'inactive' })
    await queryClient.invalidateQueries({ queryKey: jobsKey })
    toast.success(`${name} was deleted`)
  }

  return (
    <Section
      title="Personal data"
      description="The download has everything about this person, including your team’s notes, also private ones, and evaluations. Read it before you pass it on."
    >
      <div className="flex flex-wrap gap-3">
        <Button asChild variant="outline">
          <ExportLink path={`candidates/${id}`}>
            <DownloadIcon />
            Download data
          </ExportLink>
        </Button>
        <ConfirmButton
          label="Delete candidate"
          ariaLabel={`Delete candidate ${name}`}
          title={`Delete ${name}?`}
          description="This deletes their details, applications, notes, evaluations, emails and files for good. Cancel planned interviews first, so that everyone is told."
          onConfirm={remove}
        />
      </div>
    </Section>
  )
}
