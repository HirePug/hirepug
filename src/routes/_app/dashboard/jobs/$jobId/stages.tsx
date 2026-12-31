import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { useListChanges } from '#/components/sortable-row.tsx'
import { StageList } from '#/components/stage-list.tsx'
import { TraitsEditor, traitsLine } from '#/components/traits-editor.tsx'
import {
  deleteStage,
  jobQuery,
  jobsKey,
  reorder,
  saveStage,
  saveStageScorecard,
} from '#/lib/functions/jobs.ts'

export const Route = createFileRoute('/_app/dashboard/jobs/$jobId/stages')({
  // The stage to show first, for links from the board.
  validateSearch: z.object({ stage: z.uuid().optional().catch(undefined) }),
  component: Stages,
})

function Stages() {
  const { jobId } = Route.useParams()
  const { stage: highlight } = Route.useSearch()
  const {
    data: { stages },
  } = useSuspenseQuery(jobQuery(jobId))
  const changes = useListChanges(jobsKey)

  const order = (ids: string[]) => () =>
    reorder({ data: { jobId, list: 'stages', ids } })
  const rename = (stageId: string, name: string) => () =>
    saveStage({ data: { jobId, stageId, name } })

  return (
    <StageList
      key={highlight}
      highlight={highlight}
      title="Pipeline stages"
      description="The steps people go through for this job. Changes are saved as you make them."
      stages={stages.map((stage) => ({
        ...stage,
        scorecard: traitsLine(stage.scorecard),
      }))}
      changes={changes}
      onAdd={(name) => {
        let stageId = ''
        return {
          save: async () => {
            stageId = await saveStage({ data: { jobId, name } })
          },
          undo: () => deleteStage({ data: { jobId, stageId } }),
        }
      }}
      onRename={({ id, name: before }, name) => ({
        save: rename(id, name),
        undo: rename(id, before),
      })}
      onReorder={(ids) => ({
        save: order(ids),
        undo: order(stages.map((stage) => stage.id)),
      })}
      onDelete={({ id }, moveTo) => ({
        save: () => deleteStage({ data: { jobId, stageId: id, moveTo } }),
      })}
      scorecardPanel={(stageId, { onSave, ...panel }) => {
        const stage = stages.find(({ id }) => id === stageId)!
        const save = (traits: string[], original: string[]) => () =>
          saveStageScorecard({ data: { stageId, traits, original } })
        return (
          <TraitsEditor
            {...panel}
            forStage
            label={`Scorecard of ${stage.name}`}
            note="This changes only this stage of this job. Without traits, reviews only ask for a verdict and takeaways."
            traits={stage.scorecard}
            save="Save scorecard"
            onSave={(traits, original) =>
              onSave(
                {
                  save: save(traits, original),
                  undo: save(original, traits),
                },
                traits.length === 0,
              )
            }
          />
        )
      }}
    />
  )
}
