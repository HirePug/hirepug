import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import {
  Link,
  Navigate,
  Outlet,
  createFileRoute,
  redirect,
  useMatch,
  useMatches,
  useRouter,
} from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { untilClosed, useAction } from '#/components/actions.tsx'
import { AddCandidateDialog } from '#/components/candidate-form.tsx'
import {
  confirmLeaving,
  losesParts,
  unsavedParts,
} from '#/components/candidate-stepper.tsx'
import { errorMessage } from '#/components/form.tsx'
import { HiringTeamDialog } from '#/components/hiring-team-dialog.tsx'
import { BackIcon, ChevronDownIcon, PlusIcon } from '#/components/icons.tsx'
import { LostReopeningContext, UnsavedContext } from '#/components/job-form.tsx'
import { JobStatusDialog } from '#/components/job-status-dialog.tsx'
import {
  NotFoundPart,
  PageTitle,
  Tabs,
  notFoundTitle,
  tabLink,
} from '#/components/page.tsx'
import { isUnreachable } from '#/components/problem-page.tsx'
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
  removeSampleData,
} from '#/lib/functions/jobs.ts'
import {
  jobActions,
  jobStatuses,
  jobVisibilities,
  noClosingDate,
} from '#/lib/jobs.ts'
import type { JobRight } from '#/lib/jobs.ts'

/** The tabs of a job, each with the right that it needs. */
const tabs = [
  {
    to: '/dashboard/jobs/$jobId/applicants',
    label: 'Applicants',
    right: 'seeCandidates',
  },
  {
    to: '/dashboard/jobs/$jobId/details',
    label: 'Details',
    right: 'editPost',
  },
  {
    to: '/dashboard/jobs/$jobId/stages',
    label: 'Stages',
    right: 'manageJob',
  },
  {
    to: '/dashboard/jobs/$jobId/form',
    label: 'Application form',
    right: 'editPost',
  },
  {
    to: '/dashboard/jobs/$jobId/sections',
    label: 'Page sections',
    right: 'editPost',
  },
] as const

type Rights = Record<JobRight, boolean>

/** Where to go from a page of the job that the viewer has no right to, and from
 * the job's own address, which has no page. Undefined to stay. */
function otherTab(matches: { fullPath: string }[], rights: Rights) {
  const tab = tabs.find(({ to }) =>
    matches.some(({ fullPath }) => fullPath === to),
  )
  if (tab && rights[tab.right]) return undefined
  return rights.editPost
    ? '/dashboard/jobs/$jobId/details'
    : '/dashboard/jobs/$jobId/applicants'
}

export const Route = createFileRoute('/_app/dashboard/jobs/$jobId')({
  beforeLoad: async ({ context, params, matches }) => {
    const { rights } = await context.queryClient.ensureQueryData(
      jobQuery(params.jobId),
    )
    const to = otherTab(matches, rights)
    if (to) throw redirect({ to, params })
  },
  // Also when going from tab to tab, which keeps this route.
  shouldReload: ({ cause }) => cause === 'stay' || undefined,
  loader: ({ context: { queryClient }, params, cause }) => {
    const query = jobQuery(params.jobId)
    // The viewer may be taken off the job by now, or have another role. The page
    // does not wait for it.
    if (cause === 'stay') void queryClient.prefetchQuery(query)
    return queryClient.ensureQueryData(query)
  },
  head: ({ loaderData, match }) => ({
    meta: [
      {
        title:
          match.status === 'notFound'
            ? notFoundTitle
            : `${loaderData?.title ?? 'Job'} · HirePug`,
      },
    ],
  }),
  component: JobLayout,
  notFoundComponent: NotFoundPart,
})

const copied = 'Copied to a new draft'

/** Not one that fades out. */
const openDialog = ':is([role=dialog], [role=alertdialog])[data-state=open]'

/** For what had the focus and is gone. */
function focusTitle() {
  const title = document.querySelector('h1')
  if (!title) return
  title.tabIndex = -1
  title.focus({ preventScroll: true })
}

function JobLayout() {
  const { jobId } = Route.useParams()
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  // The route sets its title only when it loads, not when the job is renamed.
  useEffect(() => {
    document.title = `${job.title} · HirePug`
  }, [job.title])
  const router = useRouter()
  const queryClient = useQueryClient()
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
  // Nor are the other dialogs for the next job.
  const [shownId, setShownId] = useState(jobId)
  if (shownId !== jobId) {
    setShownId(jobId)
    setAsking(false)
    setAdding(false)
  }
  const [formVersion, setFormVersion] = useState(0)
  // This can start the form again, which would lose what is typed meanwhile.
  const [reopening, setReopening] = useState(false)
  const [lostReopening, setLostReopening] = useState<{
    jobId: string
    closesAt: Date
  }>()
  const onApplicants = useMatch({
    from: '/_app/dashboard/jobs/$jobId/applicants',
    shouldThrow: false,
  })
  const onDetails = useMatch({
    from: '/_app/dashboard/jobs/$jobId/details',
    shouldThrow: false,
  })
  const run = async <T,>(...args: Parameters<typeof runAction<T>>) => {
    setBusy(true)
    // Reopening a job never brings the dialog back.
    setSharing(undefined)
    const done = await runAction(...args)
    setBusy(false)
    return done
  }
  const isAt = (id: string) => router.latestLocation.pathname.includes(id)
  const openJob = (id: string, ignoreBlocker: boolean) =>
    router.navigate({
      to: '/dashboard/jobs/$jobId/details',
      params: { jobId: id },
      ignoreBlocker,
    })
  function duplicate() {
    const agreed = unsavedParts()
    if (losesParts(agreed) && !confirmLeaving()) return
    void run(
      async () => {
        const copyId = await duplicateJob({ data: { jobId } })
        const stays =
          !isAt(jobId) ||
          document.querySelector(openDialog) !== null ||
          // Typed since then, here or on another tab.
          [...unsavedParts()].some(([part, held]) => agreed.get(part) !== held)
        if (stays) return copyId
        // This page is still there while the copy loads.
        const opened = new AbortController()
        document.addEventListener(
          'input',
          () => {
            opened.abort()
            if (isAt(copyId)) router.history.back({ ignoreBlocker: true })
          },
          { signal: opened.signal },
        )
        await openJob(copyId, true)
        opened.abort()
        return copyId
      },
      (copyId) => {
        if (isAt(copyId)) return copied
        const message = toast.success(copied, {
          ...untilClosed,
          action: (
            <Button
              variant="ghost"
              size="sm"
              className="-my-3 ml-auto shrink-0 px-3 text-link"
              onClick={async () => {
                const asks = losesParts(unsavedParts())
                if (asks && !confirmLeaving()) return
                // Some pages have a question of their own.
                await openJob(copyId, asks)
                if (!isAt(copyId)) return
                toast.dismiss(message)
                focusTitle()
              }}
            >
              Open copy
            </Button>
          ),
        })
        return undefined
      },
    )
  }
  const { rights } = job
  // Their role can change while the page is open.
  const leaveTo = useMatches({ select: (matches) => otherTab(matches, rights) })
  const can = (action: keyof typeof jobActions) =>
    rights[jobActions[action].right] &&
    (jobActions[action].from as string[]).includes(job.status)
  const shownTabs = tabs.filter(({ right }) => rights[right])
  const disabled = unsaved || busy
  const where = [job.department, job.location].filter(Boolean).join(', ')

  return (
    <UnsavedContext value={setUnsaved}>
      {/* The design gives pages with a back link less room above. */}
      <div className="relative -mt-3 flex flex-col gap-1">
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
            {/* Everyone who manages the job can duplicate it too. */}
            {rights.editPost && (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button ref={moreButton} variant="outline">
                    More
                    <ChevronDownIcon />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-50">
                  <DropdownMenuItem disabled={disabled} onSelect={duplicate}>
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
                        const { closesAt } = job
                        const isPast = closesAt && closesAt <= new Date()
                        await run(
                          async () => {
                            const removed = await changeJobStatus({
                              data: { jobId, action: 'reopen' },
                            }).catch((error: unknown) => {
                              // It can be done all the same.
                              if (isPast && isUnreachable(error))
                                setLostReopening({ jobId, closesAt })
                              throw error
                            })
                            // Before the reload, which can fail.
                            if (removed)
                              queryClient.setQueryData(
                                jobQuery(jobId).queryKey,
                                (found) =>
                                  found && {
                                    ...found,
                                    ...noClosingDate,
                                    closesAt: null,
                                  },
                              )
                            return removed
                          },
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
            )}
            <Button asChild variant="outline">
              <a ref={viewLink} href={job.publicUrl} target="_blank">
                {job.status === 'open' ? 'View job post' : 'Preview job post'}
              </a>
            </Button>
            {can('publish') && !job.isSample && (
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
            {onApplicants && rights.workWithCandidates && !job.isSample && (
              <Button ref={addButton} onClick={() => setAdding(true)}>
                <PlusIcon className="size-5" />
                Add candidate
              </Button>
            )}
          </div>
        </div>
        {unsaved && (
          // In the room below, so that nothing moves for it.
          <p className="absolute top-full right-0 text-[15px] text-muted-foreground">
            Save your changes first.
          </p>
        )}
      </div>
      {job.isSample && <SampleNotice canRemove={job.canRemoveSample} />}
      {shownTabs.length > 1 && (
        <Tabs label="Job sections">
          {shownTabs.map(({ to, label }) => (
            <Link key={to} to={to} params={{ jobId }} {...tabLink}>
              {label}
            </Link>
          ))}
        </Tabs>
      )}
      <div
        className="contents *:transition-opacity inert:*:opacity-50 inert:*:delay-300"
        data-message-room
        inert={reopening && onDetails !== undefined}
      >
        {leaveTo ? (
          // Without asking about unsaved changes, which nobody could save.
          <Navigate to={leaveTo} params={{ jobId }} replace ignoreBlocker />
        ) : (
          <LostReopeningContext
            value={
              lostReopening?.jobId === jobId ? lostReopening.closesAt : null
            }
          >
            <Outlet key={onDetails ? formVersion : 0} />
          </LostReopeningContext>
        )}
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
      {adding && rights.workWithCandidates && (
        <AddCandidateDialog
          jobId={jobId}
          returnFocus={addButton}
          onClose={() => setAdding(false)}
        />
      )}
    </UnsavedContext>
  )
}

/** On every tab of the sample job. Only owners and admins can remove it. */
function SampleNotice({ canRemove }: { canRemove: boolean }) {
  const queryClient = useQueryClient()
  const navigate = Route.useNavigate()
  const router = useRouter()
  const { jobId } = Route.useParams()
  const [removing, setRemoving] = useState(false)

  async function remove() {
    setRemoving(true)
    try {
      await removeSampleData()
    } catch (error) {
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.error(errorMessage(error))
      setRemoving(false)
      return
    }
    // The next pages then load their lists again. Settings show the sample's
    // sources and newest applicant too. Never what is still loading: the page
    // that waits for it would fail.
    queryClient.removeQueries({ type: 'inactive', fetchStatus: 'idle' })
    // That can be from before, so wait for it and load it again.
    await Promise.allSettled(
      queryClient
        .getQueryCache()
        .findAll({ fetchStatus: 'fetching' })
        .map((query) => query.promise),
    )
    // They did not wait, and may be typing elsewhere by now.
    if (!router.latestLocation.pathname.includes(jobId)) {
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.success('Sample data removed')
      return
    }
    queryClient.removeQueries({ type: 'inactive', fetchStatus: 'idle' })
    // Leave before the rest: reloading this page's data would fail now. What is
    // not saved here belongs to the job that is gone.
    await navigate({ to: '/dashboard/jobs', ignoreBlocker: true })
    queryClient.removeQueries({
      queryKey: jobsKey,
      type: 'inactive',
      fetchStatus: 'idle',
    })
    toast.success('Sample data removed')
    // The button had it, and is gone.
    if (document.activeElement === document.body) focusTitle()
  }

  return (
    <section
      aria-label="About this sample job"
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-2xl bg-cream px-5 py-3.5"
    >
      <p className="min-w-0 flex-[1_1_320px] leading-normal">
        This is a sample job with made-up candidates. Try anything: they never
        get an email, and they do not count in reports or exports.
      </p>
      {canRemove && (
        <Button
          variant="outline"
          size="sm"
          // Not disabled, which would lose the focus.
          aria-disabled={removing}
          className="transition aria-disabled:opacity-50"
          onClick={() => {
            if (!removing) void remove()
          }}
        >
          Remove sample data
        </Button>
      )}
    </section>
  )
}
