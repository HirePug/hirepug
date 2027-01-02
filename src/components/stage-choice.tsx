import { useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { takeSecondClick } from '#/components/click-beside.ts'
import {
  FormError,
  NativeSelectField,
  SubmitButton,
  errorMessage,
} from '#/components/form.tsx'
import type { ScorecardPanel } from '#/components/stage-list.tsx'
import { useFocusWhileSaving } from '#/components/traits-editor.tsx'
import { Button } from '#/components/ui/button.tsx'
import { eventTemplatesQuery } from '#/lib/functions/event-templates.ts'
import { viewerQuery } from '#/lib/functions/session.ts'

type Choice = Pick<ScorecardPanel, 'busy' | 'onCancel'> & {
  /** Its name. */
  stage: string
  /** What the stage has now. */
  current?: { id: string }
  /** Throws what went wrong. */
  onSave: (id?: string) => Promise<void>
}

/** The menu for what one stage has from a list in the settings. */
export function StageChoice({
  label,
  none,
  save,
  empty,
  stage,
  current,
  items,
  busy,
  onSave,
  onCancel,
}: Choice & {
  /** Such as "Scorecard". */
  label: string
  /** What the first choice says. */
  none: string
  /** What the button says. */
  save: string
  /** Said when there is nothing to choose. */
  empty: ReactNode
  items: { id: string; name: string; archived: boolean }[]
}) {
  // Nothing until someone chooses, so that it follows a change by someone else.
  const [chosen, setChosen] = useState<{ id: string; name: string }>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const focusWhileSaving = useFocusWhileSaving(saving)
  const value = chosen?.id ?? current?.id ?? ''
  const isUnsaved = value !== (current?.id ?? '')
  // It stays chosen, so that nothing is saved without it by accident.
  const gone =
    chosen?.id && !items.some(({ id }) => id === value) ? chosen : undefined
  return (
    <form
      {...focusWhileSaving}
      method="post"
      data-saving={saving ? '' : undefined}
      aria-label={`${label} of ${stage}`}
      onSubmit={async (event) => {
        event.preventDefault()
        if (saving || busy) return
        takeSecondClick()
        if (!isUnsaved) return onCancel()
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
        label={label}
        name="choice"
        data-unsaved={isUnsaved ? '' : undefined}
        autoFocus
        disabled={saving}
        value={value}
        error={
          gone &&
          `"${gone.name}" is no longer in the list. Choose another ${label.toLowerCase()}.`
        }
        hint={items.length === 0 && empty}
        onChange={(event) => {
          const { value: id } = event.target
          setChosen(items.find((item) => item.id === id) ?? { id, name: '' })
          setError('')
        }}
      >
        <option value="">{none}</option>
        {gone && <option value={gone.id}>{gone.name}</option>}
        {items.map(({ id, name, archived }) => (
          <option key={id} value={id}>
            {archived ? `${name} (archived)` : name}
          </option>
        ))}
      </NativeSelectField>
      <FormError>{!gone && error}</FormError>
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton pending={saving || busy} size="sm">
          {save}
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

/** The menu for the event template of a stage, also of a default stage. */
export function EventTemplateChoice(choice: Choice) {
  const { data: eventTemplates } = useSuspenseQuery(eventTemplatesQuery)
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  const where = 'Settings, Event templates'
  return (
    <StageChoice
      {...choice}
      label="Event template"
      none="No event template"
      save="Save event template"
      items={eventTemplates.filter(
        ({ id, archived }) => !archived || id === choice.current?.id,
      )}
      empty={
        <>
          There are no event templates to choose from. Add one in{' '}
          {viewer?.organization?.canManage ? (
            <Link
              to="/settings/event-templates"
              className="text-link underline underline-offset-2"
            >
              {where}
            </Link>
          ) : (
            where
          )}
          .
        </>
      }
    />
  )
}
