import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute, stripSearchParams } from '@tanstack/react-router'
import { useState } from 'react'
import { z } from 'zod'
import { ApplicationTable } from '#/components/application-table.tsx'
import { nativeSelectClass } from '#/components/form.tsx'
import { EmptyState } from '#/components/page.tsx'
import { JobStatusDialog } from '#/components/job-status-dialog.tsx'
import { PipelineBoard, useBoardChange } from '#/components/pipeline-board.tsx'
import type { BoardChange, Stage } from '#/components/pipeline-board.tsx'
import { Segmented } from '#/components/segmented.tsx'
import { Button } from '#/components/ui/button.tsx'
import { applicationFilterSchema } from '#/lib/application.ts'
import {
  applicationsQuery,
  pipelineQuery,
} from '#/lib/functions/applications.ts'
import { jobQuery } from '#/lib/functions/jobs.ts'
import { keysOf } from '#/lib/jobs.ts'
import { boardOrders, sortCards } from '#/lib/pipeline.ts'

export const Route = createFileRoute('/_app/dashboard/jobs/$jobId/applicants')({
  validateSearch: applicationFilterSchema.extend({
    view: z.enum(['board', 'table']).default('board').catch('board'),
    order: z.enum(keysOf(boardOrders)).default('wait').catch('wait'),
  }),
  search: {
    middlewares: [
      stripSearchParams({
        q: '',
        stage: '',
        status: '',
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
    deps: { view, ...filter },
  }) => {
    if (view === 'board') {
      await queryClient.ensureQueryData(pipelineQuery(jobId))
    } else {
      await queryClient.ensureQueryData(
        applicationsQuery({ ...filter, jobId, withIds: true }),
      )
    }
  },
  component: Applicants,
})

const views = [
  { value: 'board', label: 'Board' },
  { value: 'table', label: 'Table' },
] as const

/** The last change on the board, which can be undone. */
type Last = BoardChange & { from: Stage }

function Applicants() {
  const { jobId } = Route.useParams()
  const { view, order } = Route.useSearch()
  const navigate = Route.useNavigate()
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  const { data: cards } = useQuery({
    ...pipelineQuery(jobId),
    enabled: view === 'board',
  })
  const [last, setLast] = useState<Last>()
  const [closing, setClosing] = useState(false)
  const { mutate } = useBoardChange(jobId, (change) => {
    // An undo needs no undo of its own.
    if (change.undo) return
    const from = job.stages.find((stage) => stage.id === change.card.stageId)
    setLast(from && { ...change, from })
  })

  function undo() {
    if (!last) return
    setLast(undefined)
    if (last.to === 'reject') {
      mutate({ card: last.card, to: 'restore', undo: true })
    } else if (last.to !== 'restore') {
      mutate({
        card: { ...last.card, stageId: last.to.id },
        to: last.from,
        undo: true,
      })
    }
  }

  const hired =
    last && typeof last.to === 'object' && last.to.kind === 'hired'
      ? last
      : undefined

  return (
    <>
      {hired && (
        <HiredBanner
          name={hired.card.fullName}
          canClose={job.status === 'open'}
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
          <div role="status">
            {last && !hired && (
              <div className="mr-3 flex min-h-12 items-center gap-2 rounded-full bg-tint py-0 pr-1 pl-[18px]">
                <span className="font-semibold">
                  {last.card.fullName}
                  {typeof last.to === 'object'
                    ? ` moved to ${last.to.name}`
                    : ' rejected'}
                </span>
                <Button variant="secondary" size="sm" onClick={undo}>
                  Undo
                </Button>
              </div>
            )}
          </div>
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
        <EmptyState title="No applicants yet">
          {job.status === 'open'
            ? `People who apply appear here. Share the job post${job.visibility === 'unlisted' ? '' : ' or your careers page'} to get the first ones.`
            : 'People who apply appear here once the job is published.'}
        </EmptyState>
      )}
      {view === 'board' ? <Board onChange={mutate} /> : <ApplicantTable />}
      <JobStatusDialog
        open={closing}
        jobId={jobId}
        status={job.status}
        visibility={job.visibility}
        action="close"
        onClose={() => setClosing(false)}
        onDone={() => setLast(undefined)}
      />
    </>
  )
}

function HiredBanner({
  name,
  canClose,
  onUndo,
  onClose,
}: {
  name: string
  canClose: boolean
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
        <Button variant="ghost" className="px-3.5" onClick={onUndo}>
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

function Board({ onChange }: { onChange: (change: BoardChange) => void }) {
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

function ApplicantTable() {
  const { jobId } = Route.useParams()
  const { view, order, ...filter } = Route.useSearch()
  const navigate = Route.useNavigate()
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  const { data: result } = useQuery(
    applicationsQuery({ ...filter, jobId, withIds: true }),
  )
  return (
    result && (
      <ApplicationTable
        filter={filter}
        onFilter={(changes) =>
          navigate({
            search: (previous) => ({ ...previous, ...changes }),
            replace: 'q' in changes,
          })
        }
        result={result}
        stageNames={[...new Set(job.stages.map((stage) => stage.name))]}
        jobStages={job.stages}
        jobId={jobId}
      />
    )
  )
}
