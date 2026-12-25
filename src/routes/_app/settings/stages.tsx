import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useListChanges } from '#/components/sortable-row.tsx'
import { StageList } from '#/components/stage-list.tsx'
import {
  defaultStagesQuery,
  saveDefaultStages,
} from '#/lib/functions/organization.ts'
import { withNewStage } from '#/lib/jobs.ts'
import type { DefaultStages } from '#/lib/jobs.ts'

export const Route = createFileRoute('/_app/settings/stages')({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(defaultStagesQuery),
  head: () => ({ meta: [{ title: 'Default stages · HirePug' }] }),
  component: DefaultStagesSettings,
})

function DefaultStagesSettings() {
  const { data: stages } = useSuspenseQuery(defaultStagesQuery)
  const changes = useListChanges(defaultStagesQuery.queryKey)

  /** Every change saves the whole list, and undoing puts the old one back. */
  const change = (next: DefaultStages) => ({
    save: () => saveDefaultStages({ data: { stages: next, original: stages } }),
    undo: () => saveDefaultStages({ data: { stages, original: next } }),
  })

  return (
    <StageList
      title="Default stages"
      description="New jobs start with these stages. Jobs that already exist do not change. Changes are saved as you make them."
      // No two stages have the same name.
      stages={stages.map((stage) => ({ ...stage, id: stage.name }))}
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
    />
  )
}
