import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { useListChanges } from '#/components/sortable-row.tsx'
import {
  AutomaticEmailForm,
  AutomaticEmailLine,
} from '#/components/stage-automation.tsx'
import { StageList } from '#/components/stage-list.tsx'
import { TraitsEditor, traitsLine } from '#/components/traits-editor.tsx'
import type { AutomaticEmail } from '#/lib/email-templates.ts'
import { templatesQuery } from '#/lib/functions/emails.ts'
import {
  deleteStage,
  jobQuery,
  jobsKey,
  reorder,
  saveAutomaticEmail,
  saveStage,
  saveStageScorecard,
} from '#/lib/functions/jobs.ts'

export const Route = createFileRoute('/_app/dashboard/jobs/$jobId/stages')({
  // The stage to show first, for links from the board.
  validateSearch: z.object({ stage: z.uuid().optional().catch(undefined) }),
  // Says whether email is set up, for the form of an automatic email. Never fails,
  // and only the first time: without it, the page still works.
  loader: ({ context: { queryClient } }) =>
    queryClient.getQueryState(templatesQuery.queryKey)
      ? undefined
      : queryClient.prefetchQuery(templatesQuery),
  component: Stages,
})

function Stages() {
  const { jobId } = Route.useParams()
  const { stage: highlight } = Route.useSearch()
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  const { stages, automaticEmails, senders } = job
  const changes = useListChanges(jobsKey)

  const order = (ids: string[]) => () =>
    reorder({ data: { jobId, list: 'stages', ids } })
  const rename = (stageId: string, name: string) => () =>
    saveStage({ data: { jobId, stageId, name } })

  const emailOf = (id: string) =>
    automaticEmails.find(({ stageId }) => stageId === id)

  return (
    <StageList
      key={highlight}
      highlight={highlight}
      title="Pipeline stages"
      description="The steps people go through for this job. Changes are saved as you make them."
      stages={stages.map((stage) => {
        const email = emailOf(stage.id)
        return {
          ...stage,
          scorecard: traitsLine(stage.scorecard),
          automaticEmail: email && (
            <AutomaticEmailLine email={email} senders={senders} />
          ),
        }
      })}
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
            note="This changes only this stage of this job. Without traits, reviews only ask for a verdict and takeaways, unless the reviewer chooses a scorecard."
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
      emailPanel={(stageId, { onSave, ...panel }) => {
        const save =
          (email: AutomaticEmail | null, original: AutomaticEmail | null) =>
          () =>
            saveAutomaticEmail({ data: { stageId, email, original } })
        return (
          <AutomaticEmailForm
            {...panel}
            stage={stages.find(({ id }) => id === stageId)!.name}
            saved={emailOf(stageId)}
            job={job}
            onSave={(next, original) =>
              onSave(
                { save: save(next, original), undo: save(original, next) },
                next === null,
                next?.active === false && original?.active !== false,
              )
            }
          />
        )
      }}
    />
  )
}
