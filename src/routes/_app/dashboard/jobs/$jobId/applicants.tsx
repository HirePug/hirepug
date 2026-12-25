import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import {
  Link,
  createFileRoute,
  stripSearchParams,
  useRouterState,
} from '@tanstack/react-router'
import { cn } from 'cn'
import { useRef, useState } from 'react'
import { z } from 'zod'
import { CopyButton } from '#/components/actions.tsx'
import { ApplicationTable } from '#/components/application-table.tsx'
import { AddCandidateDialog } from '#/components/candidate-form.tsx'
import { nativeSelectClass } from '#/components/form.tsx'
import { EmptyState, Tabs, tabLink } from '#/components/page.tsx'
import { JobStatusDialog } from '#/components/job-status-dialog.tsx'
import { PipelineBoard } from '#/components/pipeline-board.tsx'
import { Segmented } from '#/components/segmented.tsx'
import {
  ChangeNote,
  TableChangeNote,
  useStageChanges,
} from '#/components/stage-change.tsx'
import type { StageChange, StageChanges } from '#/components/stage-change.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  applicationFilterSchema,
  applicationTabSchema,
} from '#/lib/application.ts'
import {
  applicationsQuery,
  pipelineQuery,
} from '#/lib/functions/applications.ts'
import { jobQuery } from '#/lib/functions/jobs.ts'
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
  }) => {
    if (view === 'board') {
      await queryClient.ensureQueryData(pipelineQuery(jobId))
    } else {
      const { stages } = await queryClient.ensureQueryData(jobQuery(jobId))
      await queryClient.ensureQueryData(tableQuery(jobId, stages, search))
    }
  },
  // The search box, the tabs and their focus stay while other rows load.
  pendingMs: Infinity,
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
  const moves = useStageChanges(job.stages)
  const { last, undo } = moves

  const hired =
    view === 'board' && typeof last?.to === 'object' && last.to.kind === 'hired'
      ? last
      : undefined

  return (
    <>
      {hired && (
        <HiredBanner
          name={hired.card.fullName}
          canClose={job.status === 'open'}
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
        <div className="flex flex-wrap items-center gap-y-3">
          {view === 'board' && (
            <div role="status" className="mr-3 empty:mr-0">
              {!hired && <ChangeNote changes={moves} />}
            </div>
          )}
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
      </div>
      {view === 'board' && cards?.length === 0 && (
        <EmptyState
          title="The board is empty"
          action={
            job.status === 'open' ? (
              <CopyButton text={job.publicUrl} what="job link" />
            ) : (
              <Button ref={addButton} onClick={() => setAdding(true)}>
                Add candidate
              </Button>
            )
          }
        >
          {job.status === 'open'
            ? 'People who apply appear here. Share the job link to get the first ones.'
            : job.status === 'draft'
              ? 'People who apply appear here once the job is published. You can already add people yourself.'
              : 'This job takes no new applications. You can still add people yourself.'}
        </EmptyState>
      )}
      {view === 'board' ? (
        <Board onChange={moves.change} />
      ) : (
        <ApplicantTable moves={moves} />
      )}
      <JobStatusDialog
        open={closing}
        jobId={jobId}
        status={job.status}
        visibility={job.visibility}
        action="close"
        onClose={() => setClosing(false)}
        onDone={moves.clear}
      />
      {adding && (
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
  saving,
  onUndo,
  onClose,
}: {
  name: string
  canClose: boolean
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
          variant="ghost"
          className="px-3.5"
          disabled={saving}
          onClick={onUndo}
        >
          Undo
        </Button>
        {canClose && (
          <Button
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

function Board({ onChange }: { onChange: (change: StageChange) => void }) {
  const { jobId } = Route.useParams()
  const { order } = Route.useSearch()
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  const { data: cards } = useSuspenseQuery(pipelineQuery(jobId))
  return (
    <PipelineBoard
      stages={job.stages}
      cards={sortCards(cards, order)}
      onChange={onChange}
    />
  )
}

function ApplicantTable({ moves }: { moves: StageChanges }) {
  const { jobId } = Route.useParams()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  const { data: result, isFetching } = useQuery(
    tableQuery(jobId, job.stages, search),
  )
  const tab = shownTab(search.tab, job.stages)
  // Where the browser is going, to mark a tab before its rows are there.
  const next = useRouterState({
    select: ({ location: { pathname, search: to } }) =>
      pathname.endsWith('/applicants') ? (to.tab ?? 'active') : undefined,
  })
  const marked = shownTab(next ?? search.tab, job.stages)
  if (!result) return null
  return (
    <>
      <Tabs label="Candidates by stage">
        {[
          { id: 'active', name: 'In process' },
          ...job.stages,
          { id: 'rejected', name: 'Rejected' },
          { id: 'withdrawn', name: 'Withdrawn' },
        ].map(({ id, name }) => (
          <Link
            key={id}
            from={Route.fullPath}
            search={(previous) => ({ ...previous, tab: id, page: 1 })}
            resetScroll={false}
            // The router compares the whole address, also the page.
            activeOptions={{ exact: true }}
            aria-current={id === marked ? 'page' : undefined}
            className={cn(
              tabLink.className,
              'gap-1.5 focus-visible:-outline-offset-3',
              id === marked && tabLink.activeProps.className,
            )}
          >
            {name}{' '}
            <span>{(result.tabCounts?.[id] ?? 0).toLocaleString('en-US')}</span>
          </Link>
        ))}
      </Tabs>
      <ApplicationTable
        filter={{ q: search.q, page: search.page, stage: '', status: '' }}
        tab={tab}
        onFilter={({ q = search.q, page = search.page }) =>
          navigate({
            search: (previous) => ({ ...previous, q, page }),
            replace: q !== search.q,
          })
        }
        result={result}
        stages={job.stages}
        jobId={jobId}
        changes={moves}
      />
      <TableChangeNote
        changes={moves}
        rows={result.rows}
        loading={isFetching}
      />
    </>
  )
}
