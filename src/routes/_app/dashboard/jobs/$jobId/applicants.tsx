import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import {
  Link,
  createFileRoute,
  stripSearchParams,
  useRouter,
} from '@tanstack/react-router'
import { cn } from 'cn'
import { Suspense, useEffect, useRef, useState } from 'react'
import type { Ref } from 'react'
import { z } from 'zod'
import { CopyButton } from '#/components/actions.tsx'
import { ApplicationTable } from '#/components/application-table.tsx'
import { AddCandidateDialog } from '#/components/candidate-form.tsx'
import { nativeSelectClass } from '#/components/form.tsx'
import { EmptyState, LoadingPart, Tabs, tabLink } from '#/components/page.tsx'
import { JobStatusDialog } from '#/components/job-status-dialog.tsx'
import { PipelineBoard } from '#/components/pipeline-board.tsx'
import { Segmented } from '#/components/segmented.tsx'
import {
  FloatingChangeNote,
  TableChangeNote,
  useStageChanges,
} from '#/components/stage-change.tsx'
import type { StageChanges } from '#/components/stage-change.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  applicationFilterSchema,
  applicationTabSchema,
} from '#/lib/application.ts'
import {
  applicationsQuery,
  pipelineQuery,
} from '#/lib/functions/applications.ts'
import { jobQuery, jobsKey } from '#/lib/functions/jobs.ts'
import { keysOf } from '#/lib/jobs.ts'
import { boardOrders, sortCards } from '#/lib/pipeline.ts'

export const Route = createFileRoute('/_app/dashboard/jobs/$jobId/applicants')({
  validateSearch: applicationFilterSchema.pick({ q: true, page: true }).extend({
    tab: applicationTabSchema.default('active').catch('active'),
    view: z.enum(['board', 'table']).default('board').catch('board'),
    order: z.enum(keysOf(boardOrders)).default('wait').catch('wait'),
  }),
  search: {
    middlewares: [
      stripSearchParams({
        q: '',
        tab: 'active',
        page: 1,
        view: 'board',
        order: 'wait',
      }),
    ],
  },
  loaderDeps: ({ search: { order, ...search } }) => search,
  loader: async ({
    context: { queryClient },
    params: { jobId },
    deps: { view, ...search },
    cause,
  }) => {
    // The page loads the rest itself. Waiting here would replace the search box
    // and the tabs with "Loading…", and lose the focus.
    if (cause === 'stay') {
      // React Query does not try again by itself what sent someone to the page
      // for errors.
      queryClient.removeQueries({
        queryKey: jobsKey,
        predicate: ({ state }) =>
          state.status === 'error' && state.data === undefined,
      })
      return
    }
    const load = async () => {
      if (view === 'board') {
        await queryClient.ensureQueryData(pipelineQuery(jobId))
      } else {
        const { stages } = await queryClient.ensureQueryData(jobQuery(jobId))
        await queryClient.ensureQueryData(tableQuery(jobId, stages, search))
      }
    }
    // Resting on a link only starts it. A click would wait for this loader too,
    // also on the page itself. What fails is tried again after the click.
    if (cause === 'preload') void load().catch(() => {})
    else await load()
  },
  // Or going to another job would keep the last change and its Undo.
  remountDeps: ({ params }) => params.jobId,
  component: Applicants,
})

/** The people in the chosen tab, or in process if its stage is gone. */
function tableQuery(
  jobId: string,
  stages: { id: string }[],
  { q, page, tab }: { q: string; page: number; tab: string },
) {
  return applicationsQuery({
    q,
    page,
    stage: '',
    status: '',
    tab: shownTab(tab, stages),
    jobId,
    withIds: true,
  })
}

const shownTab = (tab: string, stages: { id: string }[]) =>
  tab === 'rejected' ||
  tab === 'withdrawn' ||
  stages.some((stage) => stage.id === tab)
    ? tab
    : 'active'

const views = [
  { value: 'board', label: 'Board' },
  { value: 'table', label: 'Table' },
] as const

function Applicants() {
  const { jobId } = Route.useParams()
  const { view, order } = Route.useSearch()
  const navigate = Route.useNavigate()
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  const { data: cards } = useQuery({
    ...pipelineQuery(jobId),
    enabled: view === 'board',
  })
  const [closing, setClosing] = useState(false)
  const [adding, setAdding] = useState(false)
  const addButton = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const undoButton = useRef<HTMLButtonElement>(null)
  const moves = useStageChanges(job.stages, undoButton)
  const { last, undo } = moves
  const { manageJob, workWithCandidates } = job.rights

  const hired =
    workWithCandidates &&
    view === 'board' &&
    typeof last?.to === 'object' &&
    last.to.kind === 'hired'
      ? last
      : undefined

  return (
    <>
      {hired && (
        <HiredBanner
          name={hired.card.fullName}
          canClose={job.status === 'open' && manageJob}
          closeButton={closeButton}
          undoButton={undoButton}
          saving={moves.saving.length > 0}
          onUndo={undo}
          onClose={() => setClosing(true)}
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <Segmented
          label="View"
          options={views}
          value={view}
          onChange={(value) =>
            navigate({ search: (previous) => ({ ...previous, view: value }) })
          }
        />
        {view === 'board' && (
          <select
            aria-label="Order"
            value={order}
            onChange={(event) =>
              navigate({
                search: (previous) => ({
                  ...previous,
                  order: event.target.value as keyof typeof boardOrders,
                }),
                replace: true,
              })
            }
            className={`${nativeSelectClass} rounded-full`}
          >
            {keysOf(boardOrders).map((key) => (
              <option key={key} value={key}>
                {boardOrders[key]}
              </option>
            ))}
          </select>
        )}
      </div>
      {view === 'board' && cards?.length === 0 && (
        <EmptyState
          title="The board is empty"
          action={
            job.status === 'open' ? (
              <CopyButton text={job.publicUrl} what="job link" />
            ) : (
              workWithCandidates &&
              !job.isSample && (
                <Button ref={addButton} onClick={() => setAdding(true)}>
                  Add candidate
                </Button>
              )
            )
          }
        >
          {job.isSample
            ? 'This is a sample job, so nobody can be added to it.'
            : job.status === 'open'
              ? 'People who apply appear here. Share the job link to reach more people.'
              : job.status === 'draft'
                ? `People who apply appear here once the job is published.${workWithCandidates ? ' You can already add people yourself.' : ''}`
                : `This job takes no new applications.${workWithCandidates ? ' You can still add people yourself.' : ''}`}
        </EmptyState>
      )}
      {view === 'board' ? (
        <>
          <Suspense fallback={<LoadingPart />}>
            <Board moves={moves} />
          </Suspense>
          {workWithCandidates && (
            <FloatingChangeNote
              // The banner says it already.
              changes={hired ? { ...moves, last: undefined } : moves}
              button={undoButton}
            />
          )}
        </>
      ) : (
        <ApplicantTable moves={moves} />
      )}
      <JobStatusDialog
        open={closing}
        jobId={jobId}
        status={job.status}
        visibility={job.visibility}
        action="close"
        returnFocus={closeButton}
        onClose={() => setClosing(false)}
        onDone={moves.clear}
      />
      {adding && workWithCandidates && (
        <AddCandidateDialog
          jobId={jobId}
          returnFocus={addButton}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  )
}

function HiredBanner({
  name,
  canClose,
  closeButton,
  undoButton,
  saving,
  onUndo,
  onClose,
}: {
  name: string
  canClose: boolean
  closeButton: Ref<HTMLButtonElement>
  undoButton: Ref<HTMLButtonElement>
  saving: boolean
  onUndo: () => void
  onClose: () => void
}) {
  const { jobId } = Route.useParams()
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  const { data: cards } = useQuery(pipelineQuery(jobId))
  const hiredStages = new Set(
    job.stages.filter((s) => s.kind === 'hired').map((s) => s.id),
  )
  const left = (cards ?? []).filter((c) => !hiredStages.has(c.stageId)).length
  return (
    <section
      role="status"
      className="flex flex-wrap items-center gap-x-6 gap-y-4 rounded-2xl bg-cream px-6 py-5"
    >
      <img src="/pug.svg" alt="" className="h-20 w-28 shrink-0" />
      <div className="flex flex-[1_1_300px] flex-col gap-1">
        <h2 className="text-[26px] leading-tight font-bold tracking-[-0.02em]">
          {name} is hired!
        </h2>
        <p className="leading-[1.45]">
          You found your {job.title}. {left}{' '}
          {left === 1 ? 'person is' : 'people are'} still waiting to hear from
          you.
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        <Button
          ref={undoButton}
          variant="ghost"
          className="px-3.5"
          disabled={saving}
          onClick={onUndo}
        >
          Undo
        </Button>
        {canClose && (
          <Button
            ref={closeButton}
            className="bg-background text-foreground hover:bg-tint"
            onClick={onClose}
          >
            Close job
          </Button>
        )}
      </div>
    </section>
  )
}

function Board({ moves }: { moves: StageChanges }) {
  const { jobId } = Route.useParams()
  const { order } = Route.useSearch()
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  const { data: cards } = useSuspenseQuery(pipelineQuery(jobId))
  return (
    <PipelineBoard
      stages={job.stages}
      cards={sortCards(cards, order)}
      canEdit={job.rights.manageJob}
      canMove={job.rights.workWithCandidates}
      changes={moves}
    />
  )
}

function ApplicantTable({ moves }: { moves: StageChanges }) {
  const { jobId } = Route.useParams()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  const {
    data: result,
    isFetching,
    isPlaceholderData,
  } = useQuery({
    ...tableQuery(jobId, job.stages, search),
    // The page for errors, unless there is something to show.
    throwOnError: (_, query) => query.state.data === undefined,
  })
  const tab = shownTab(search.tab, job.stages)
  const tabs = (
    <StageTabs tab={tab} stages={job.stages} counts={result?.tabCounts} />
  )
  if (!result) {
    return (
      <>
        {tabs}
        <LoadingPart />
      </>
    )
  }
  return (
    <>
      {tabs}
      <ApplicationTable
        filter={{ q: search.q, page: search.page, stage: '', status: '' }}
        tab={tab}
        onFilter={(changes) =>
          navigate({
            search: (previous) => ({ ...previous, ...changes }),
            replace: 'q' in changes,
            resetScroll: !('q' in changes),
          })
        }
        result={result}
        loading={isPlaceholderData}
        stages={job.stages}
        canWork={job.rights.workWithCandidates}
        jobId={jobId}
        isSample={job.isSample}
        changes={moves}
      />
      {job.rights.workWithCandidates && (
        <TableChangeNote
          changes={moves}
          rows={result.rows}
          loading={isFetching}
        />
      )}
    </>
  )
}

function StageTabs({
  tab,
  stages,
  counts,
}: {
  tab: string
  stages: { id: string; name: string }[]
  /** Undefined until they are there. */
  counts?: Record<string, number>
}) {
  const chosen = useRef<HTMLAnchorElement>(null)
  const router = useRouter()
  // The counts make the tabs wider.
  const counted = counts !== undefined
  useEffect(() => {
    // Only the row scrolls. scrollIntoView would also move the page.
    const show = () => {
      const row = chosen.current?.parentElement
      if (!chosen.current || !row) return
      const link = chosen.current.getBoundingClientRect()
      const { left, right } = row.getBoundingClientRect()
      if (link.left < left) row.scrollLeft += link.left - left
      else if (link.right > right) {
        // The start of a name that is longer than the row stays in view.
        row.scrollLeft += Math.min(link.right - right, link.left - left)
      }
    }
    show()
    // Going back, the router first puts the row where it was.
    return router.subscribe('onRendered', show)
  }, [tab, counted, router])
  return (
    <Tabs label="Candidates by stage">
      {[
        { id: 'active', name: 'In process' },
        ...stages,
        { id: 'rejected', name: 'Rejected' },
        { id: 'withdrawn', name: 'Withdrawn' },
      ].map(({ id, name }) => (
        <Link
          key={id}
          ref={id === tab ? chosen : undefined}
          from={Route.fullPath}
          search={(previous) => ({ ...previous, tab: id, page: 1 })}
          resetScroll={false}
          // The router compares the whole address, also the page.
          activeOptions={{ exact: true }}
          aria-current={id === tab ? 'page' : undefined}
          className={cn(
            tabLink.className,
            'gap-1.5 focus-visible:-outline-offset-3',
            id === tab && tabLink.activeProps.className,
          )}
        >
          {name}{' '}
          {counts && <span>{(counts[id] ?? 0).toLocaleString('en-US')}</span>}
        </Link>
      ))}
    </Tabs>
  )
}
