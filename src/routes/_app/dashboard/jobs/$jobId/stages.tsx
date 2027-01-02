import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { useListChanges } from '#/components/sortable-row.tsx'
import {
  AutomaticEmailForm,
  AutomaticEmailLine,
} from '#/components/stage-automation.tsx'
import { EventTemplateChoice } from '#/components/stage-choice.tsx'
import { StageList } from '#/components/stage-list.tsx'
import { TraitsEditor, traitsLine } from '#/components/traits-editor.tsx'
import { askIfEmailIsSetUp } from '#/lib/functions/emails.ts'
import { eventTemplatesQuery } from '#/lib/functions/event-templates.ts'
import {
  deleteStage,
  jobQuery,
  jobsKey,
  reorder,
  saveAutomaticEmail,
  saveStage,
  saveStageEventTemplate,
  saveStageScorecard,
} from '#/lib/functions/jobs.ts'

export const Route = createFileRoute('/_app/dashboard/jobs/$jobId/stages')({
  // The stage to show first, for links from the board.
  validateSearch: z.object({ stage: z.uuid().optional().catch(undefined) }),
  loader: ({ context: { queryClient } }) =>
    Promise.all([
      // For the form of an automatic email.
      askIfEmailIsSetUp(queryClient),
      queryClient.ensureQueryData(eventTemplatesQuery),
    ]),
  component: Stages,
})

function Stages() {
  const { jobId } = Route.useParams()
  const { stage: highlight } = Route.useSearch()
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  // For the form below a stage: what nothing on the page uses is forgotten after a
  // while, and the page would go away while it loads again.
  useSuspenseQuery(eventTemplatesQuery)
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
          eventTemplate: stage.eventTemplate?.name,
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
      eventPanel={(stageId, { onSave, ...panel }) => {
        const stage = stages.find(({ id }) => id === stageId)!
        const original = stage.eventTemplate?.id ?? null
        return (
          <EventTemplateChoice
            {...panel}
            stage={stage.name}
            current={stage.eventTemplate ?? undefined}
            onSave={(chosen) => {
              const eventTemplateId = chosen ?? null
              return onSave(
                {
                  save: () =>
                    saveStageEventTemplate({
                      data: { stageId, eventTemplateId, original },
                    }),
                  undo: () =>
                    saveStageEventTemplate({
                      data: {
                        stageId,
                        eventTemplateId: original,
                        original: eventTemplateId,
                        isUndo: true,
                      },
                    }),
                },
                !eventTemplateId,
              )
            }}
          />
        )
      }}
      emailPanel={(stageId, { onSave, ...panel }) => (
        <AutomaticEmailForm
          {...panel}
          stage={stages.find(({ id }) => id === stageId)!.name}
          saved={emailOf(stageId)}
          job={job}
          onSave={(next, original) => {
            let undoKey: string | undefined
            return onSave(
              {
                save: async () => {
                  undoKey = await saveAutomaticEmail({
                    data: { stageId, email: next, original },
                  })
                },
                undo: () =>
                  saveAutomaticEmail({
                    data: { stageId, email: original, original: next, undoKey },
                  }),
              },
              next === null,
              next?.active === false && original?.active !== false,
            )
          }}
        />
      )}
    />
  )
}
