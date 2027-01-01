import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useListChanges } from '#/components/sortable-row.tsx'
import { EventTemplateChoice, StageChoice } from '#/components/stage-choice.tsx'
import { StageList } from '#/components/stage-list.tsx'
import { isOffered } from '#/components/traits-editor.tsx'
import { eventTemplatesQuery } from '#/lib/functions/event-templates.ts'
import {
  defaultStagesQuery,
  saveDefaultStages,
} from '#/lib/functions/organization.ts'
import { scorecardsQuery } from '#/lib/functions/scorecards.ts'
import { withNewStage } from '#/lib/jobs.ts'
import type { DefaultStages } from '#/lib/jobs.ts'

export const Route = createFileRoute('/_app/settings/stages')({
  loader: ({ context: { queryClient } }) =>
    Promise.all([
      queryClient.ensureQueryData(defaultStagesQuery),
      queryClient.ensureQueryData(scorecardsQuery),
      queryClient.ensureQueryData(eventTemplatesQuery),
    ]),
  head: () => ({ meta: [{ title: 'Default stages · HirePug' }] }),
  component: DefaultStagesSettings,
})

function DefaultStagesSettings() {
  const { data: stages } = useSuspenseQuery(defaultStagesQuery)
  const { data: scorecards } = useSuspenseQuery(scorecardsQuery)
  const { data: eventTemplates } = useSuspenseQuery(eventTemplatesQuery)
  const changes = useListChanges(defaultStagesQuery.queryKey)

  /** Every change saves the whole list, and undoing puts the old one back. */
  const change = (next: DefaultStages) => ({
    save: () => saveDefaultStages({ data: { stages: next, original: stages } }),
    undo: () =>
      saveDefaultStages({ data: { stages, original: next, isUndo: true } }),
  })
  const scorecardOf = (stageName: string) => {
    const stage = stages.find(({ name }) => name === stageName)
    return scorecards.find(({ id }) => id === stage?.scorecardId)
  }

  const eventTemplateOf = (stageName: string) => {
    const stage = stages.find(({ name }) => name === stageName)
    return eventTemplates.find(({ id }) => id === stage?.eventTemplateId)
  }
  const withChoice = (
    stageName: string,
    choice: Pick<DefaultStages[number], 'scorecardId' | 'eventTemplateId'>,
  ) =>
    change(
      stages.map((stage) =>
        stage.name === stageName ? { ...stage, ...choice } : stage,
      ),
    )

  return (
    <StageList
      title="Default stages"
      description="New jobs start with these stages, their scorecards and their event templates. Jobs that already exist do not change. Changes are saved as you make them."
      // No two stages have the same name.
      stages={stages.map(({ name, kind }) => ({
        id: name,
        name,
        kind,
        scorecard: scorecardOf(name)?.name,
        eventTemplate: eventTemplateOf(name)?.name,
      }))}
      moreIdeas={
        stages.some((stage) => stage.kind === 'offer') ? [] : ['Offer']
      }
      changes={changes}
      onAdd={(name) => change(withNewStage(stages, name))}
      onRename={({ id }, name) =>
        change(
          stages.map((stage) =>
            stage.name === id ? { ...stage, name } : stage,
          ),
        )
      }
      onReorder={(ids) =>
        change(ids.map((id) => stages.find((stage) => stage.name === id)!))
      }
      onDelete={({ id }) => change(stages.filter((stage) => stage.name !== id))}
      scorecardPanel={(stageName, { onSave, ...panel }) => {
        const current = scorecardOf(stageName)
        return (
          <StageChoice
            {...panel}
            label="Scorecard"
            none="No scorecard"
            save="Save scorecard"
            stage={stageName}
            current={current}
            items={scorecards.filter(
              (item) => isOffered(item) || item === current,
            )}
            empty={
              <>
                There are no scorecards to choose from. Add one with traits in{' '}
                <Link
                  to="/settings/scorecards"
                  className="text-link underline underline-offset-2"
                >
                  Settings, Scorecards
                </Link>
                .
              </>
            }
            onSave={(scorecardId) =>
              onSave(withChoice(stageName, { scorecardId }), !scorecardId)
            }
          />
        )
      }}
      eventPanel={(stageName, { onSave, ...panel }) => (
        <EventTemplateChoice
          {...panel}
          stage={stageName}
          current={eventTemplateOf(stageName)}
          onSave={(eventTemplateId) =>
            onSave(withChoice(stageName, { eventTemplateId }), !eventTemplateId)
          }
        />
      )}
    />
  )
}
