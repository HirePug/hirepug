import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, Outlet, createFileRoute, useMatch } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { useAction } from '#/components/actions.tsx'
import { AddCandidateDialog } from '#/components/candidate-form.tsx'
import { HiringTeamDialog } from '#/components/hiring-team-dialog.tsx'
import { BackIcon, ChevronDownIcon, PlusIcon } from '#/components/icons.tsx'
import { UnsavedContext } from '#/components/job-form.tsx'
import { JobStatusDialog } from '#/components/job-status-dialog.tsx'
import { PageTitle, Tabs, tabLink } from '#/components/page.tsx'
import { ShareJobDialog } from '#/components/share-job-dialog.tsx'
import { LocalTime } from '#/components/time.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import {
  changeJobStatus,
  duplicateJob,
  jobQuery,
  jobsKey,
} from '#/lib/functions/jobs.ts'
import { jobActions, jobStatuses, jobVisibilities } from '#/lib/jobs.ts'

export const Route = createFileRoute('/_app/dashboard/jobs/$jobId')({
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(jobQuery(params.jobId)),
  head: ({ loaderData }) => ({
    meta: [{ title: `${loaderData?.title ?? 'Job'} · HirePug` }],
  }),
  component: JobLayout,
})

function JobLayout() {
  const { jobId } = Route.useParams()
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  const navigate = Route.useNavigate()
  const runAction = useAction(jobsKey)
  const [unsaved, setUnsaved] = useState(false)
  const [busy, setBusy] = useState(false)
  // The dialog stays mounted, so closing it lets Radix clean up after it.
  const [asking, setAsking] = useState(false)
  const [statusAction, setStatusAction] = useState<'close' | 'archive'>('close')
  const ask = (action: 'close' | 'archive') => {
    setStatusAction(action)
    setAsking(true)
  }
  // The id, because this page stays mounted when going from job to job.
  const [sharing, setSharing] = useState<string>()
  const moreButton = useRef<HTMLButtonElement>(null)
  const viewLink = useRef<HTMLAnchorElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const [adding, setAdding] = useState(false)
  const [formVersion, setFormVersion] = useState(0)
  // This can start the form again, which would lose what is typed meanwhile.
  const [reopening, setReopening] = useState(false)
  const onApplicants = useMatch({
    from: '/_app/dashboard/jobs/$jobId/applicants',
    shouldThrow: false,
  })
  const onDetails = useMatch({
    from: '/_app/dashboard/jobs/$jobId/details',
    shouldThrow: false,
  })
  const run = async (...args: Parameters<typeof runAction>) => {
    setBusy(true)
    // Reopening a job never brings the dialog back.
    setSharing(undefined)
    const done = await runAction(...args)
    setBusy(false)
    return done
  }
  const can = (action: keyof typeof jobActions) =>
    (jobActions[action].from as string[]).includes(job.status)
  const disabled = unsaved || busy
  const where = [job.department, job.location].filter(Boolean).join(', ')

  return (
    <UnsavedContext value={setUnsaved}>
      {/* The design gives pages with a back link less room above. */}
      <div className="-mt-3 flex flex-col gap-1">
        <Link
          to="/dashboard/jobs"
          className="flex min-h-11 items-center gap-1.5 self-start font-semibold text-link hover:text-primary"
        >
          <BackIcon />
          All jobs
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-2.5">
            <PageTitle>
              <span className="break-words">{job.title}</span>
            </PageTitle>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-muted-foreground">
              <Badge>{jobStatuses[job.status]}</Badge>
              {job.visibility === 'unlisted' && (
                <Badge variant="secondary">{jobVisibilities.unlisted}</Badge>
              )}
              {job.status === 'open' && job.closesAt && (
                <span>
                  Closes <LocalTime at={job.closesAt} />
                </span>
              )}
              {where && <span className="min-w-0 wrap-anywhere">{where}</span>}
              <HiringTeamDialog
                key={jobId}
                jobId={jobId}
                people={job.team}
                disabled={disabled}
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button ref={moreButton} variant="outline">
                  More
                  <ChevronDownIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-50">
                <DropdownMenuItem
                  disabled={disabled}
                  onSelect={() =>
                    run(async () => {
                      const copyId = await duplicateJob({ data: { jobId } })
                      await navigate({
                        to: '/dashboard/jobs/$jobId/details',
                        params: { jobId: copyId },
                      })
                    }, 'Copied to a new draft')
                  }
                >
                  Duplicate job
                </DropdownMenuItem>
                {can('close') && (
                  <DropdownMenuItem
                    disabled={disabled}
                    onSelect={() => ask('close')}
                  >
                    Close job
                  </DropdownMenuItem>
                )}
                {can('reopen') && (
                  <DropdownMenuItem
                    disabled={disabled}
                    onSelect={async () => {
                      setReopening(true)
                      await run(
                        () =>
                          changeJobStatus({
                            data: { jobId, action: 'reopen' },
                          }),
                        (removed) => {
                          if (!removed) return jobActions.reopen.done
                          // The details form still has the old date.
                          setFormVersion((version) => version + 1)
                          return 'Job reopened. Its closing date has passed, so it was removed.'
                        },
                      )
                      setReopening(false)
                    }}
                  >
                    Reopen job
                  </DropdownMenuItem>
                )}
                {can('archive') && (
                  <DropdownMenuItem
                    disabled={disabled}
                    onSelect={() => ask('archive')}
                  >
                    Archive job
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button asChild variant="outline">
              <a ref={viewLink} href={job.publicUrl} target="_blank">
                {job.status === 'open' ? 'View job post' : 'Preview job post'}
              </a>
            </Button>
            {can('publish') && (
              <Button
                disabled={disabled}
                onClick={async () => {
                  const done = await run(
                    () =>
                      changeJobStatus({ data: { jobId, action: 'publish' } }),
                    jobActions.publish.done,
                  )
                  // Only drafts are published, so this is always the first time.
                  if (done) setSharing(jobId)
                }}
              >
                Publish job
              </Button>
            )}
            {onApplicants && (
              <Button ref={addButton} onClick={() => setAdding(true)}>
                <PlusIcon className="size-5" />
                Add candidate
              </Button>
            )}
          </div>
        </div>
        {unsaved && (
          <p className="text-right text-[15px] text-muted-foreground">
            Save your changes first.
          </p>
        )}
      </div>
      <Tabs label="Job sections">
        <Link
          to="/dashboard/jobs/$jobId/applicants"
          params={{ jobId }}
          {...tabLink}
        >
          Applicants
        </Link>
        <Link
          to="/dashboard/jobs/$jobId/details"
          params={{ jobId }}
          {...tabLink}
        >
          Details
        </Link>
        <Link
          to="/dashboard/jobs/$jobId/stages"
          params={{ jobId }}
          {...tabLink}
        >
          Stages
        </Link>
        <Link to="/dashboard/jobs/$jobId/form" params={{ jobId }} {...tabLink}>
          Application form
        </Link>
      </Tabs>
      <div
        className="contents *:transition-opacity inert:*:opacity-50 inert:*:delay-300"
        inert={reopening && onDetails !== undefined}
      >
        <Outlet key={onDetails ? formVersion : 0} />
      </div>
      <JobStatusDialog
        open={asking}
        jobId={jobId}
        status={job.status}
        visibility={job.visibility}
        action={statusAction}
        returnFocus={moreButton}
        onClose={() => setAsking(false)}
      />
      <ShareJobDialog
        // Until the job has reloaded, its address is that of the preview.
        open={sharing === jobId && job.status === 'open'}
        job={job}
        returnFocus={viewLink}
        onClose={() => setSharing(undefined)}
      />
      {adding && (
        <AddCandidateDialog
          jobId={jobId}
          returnFocus={addButton}
          onClose={() => setAdding(false)}
        />
      )}
    </UnsavedContext>
  )
}
