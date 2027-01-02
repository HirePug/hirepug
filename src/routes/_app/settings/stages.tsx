import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { takeSecondClick } from '#/components/click-beside.ts'
import {
  FormError,
  NativeSelectField,
  SubmitButton,
  errorMessage,
} from '#/components/form.tsx'
import { useListChanges } from '#/components/sortable-row.tsx'
import { StageList } from '#/components/stage-list.tsx'
import type { ScorecardPanel } from '#/components/stage-list.tsx'
import { isOffered, useFocusWhileSaving } from '#/components/traits-editor.tsx'
import { Button } from '#/components/ui/button.tsx'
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
    ]),
  head: () => ({ meta: [{ title: 'Default stages · HirePug' }] }),
  component: DefaultStagesSettings,
})

function DefaultStagesSettings() {
  const { data: stages } = useSuspenseQuery(defaultStagesQuery)
  const { data: scorecards } = useSuspenseQuery(scorecardsQuery)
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

  return (
    <StageList
      title="Default stages"
      description="New jobs start with these stages and their scorecards. Jobs that already exist do not change. Changes are saved as you make them."
      // No two stages have the same name.
      stages={stages.map(({ name, kind }) => ({
        id: name,
        name,
        kind,
        scorecard: scorecardOf(name)?.name,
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
          <ScorecardChoice
            {...panel}
            stage={stageName}
            current={current}
            items={scorecards
              .filter((item) => isOffered(item) || item === current)
              .map(({ id, name, archived }) => ({
                id,
                name: archived ? `${name} (archived)` : name,
              }))}
            onSave={(scorecardId) =>
              onSave(
                change(
                  stages.map((stage) =>
                    stage.name === stageName
                      ? { ...stage, scorecardId }
                      : stage,
                  ),
                ),
                !scorecardId,
              )
            }
          />
        )
      }}
    />
  )
}

/** The menu for the scorecard of one default stage. */
function ScorecardChoice({
  stage,
  current,
  items,
  busy,
  onSave,
  onCancel,
}: Pick<ScorecardPanel, 'busy' | 'onCancel'> & {
  /** Its name. */
  stage: string
  /** What the stage has now. */
  current?: { id: string }
  items: { id: string; name: string }[]
  /** Throws what went wrong. */
  onSave: (scorecardId?: string) => Promise<void>
}) {
  // Nothing until someone chooses, so that it follows a change by someone else.
  const [chosen, setChosen] = useState<{ id: string; name: string }>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const focusWhileSaving = useFocusWhileSaving(saving)
  const value = chosen?.id ?? current?.id ?? ''
  // It stays chosen, so that nothing is saved without it by accident.
  const gone =
    chosen?.id && !items.some(({ id }) => id === value) ? chosen : undefined
  return (
    <form
      {...focusWhileSaving}
      method="post"
      aria-label={`Scorecard of ${stage}`}
      onSubmit={async (event) => {
        event.preventDefault()
        if (saving || busy) return
        takeSecondClick()
        if (value === (current?.id ?? '')) return onCancel()
        setError('')
        setSaving(true)
        try {
          await onSave(value || undefined)
        } catch (failed) {
          setError(errorMessage(failed))
        }
        setSaving(false)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onCancel()
      }}
      className="flex max-w-lg flex-col gap-4 outline-none"
    >
      <NativeSelectField
        label="Scorecard"
        name="scorecard"
        autoFocus
        disabled={saving}
        value={value}
        error={
          gone &&
          `"${gone.name}" is no longer in the list. Choose another scorecard.`
        }
        hint={
          items.length === 0 && (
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
          )
        }
        onChange={(event) => {
          const { value: id } = event.target
          setChosen(items.find((item) => item.id === id) ?? { id, name: '' })
          setError('')
        }}
      >
        <option value="">No scorecard</option>
        {gone && <option value={gone.id}>{gone.name}</option>}
        {items.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </NativeSelectField>
      <FormError>{!gone && error}</FormError>
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton pending={saving || busy} size="sm">
          Save scorecard
        </SubmitButton>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="px-3.5"
          onClick={() => {
            takeSecondClick()
            onCancel()
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  )
}
