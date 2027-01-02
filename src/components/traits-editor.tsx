import { useQuery } from '@tanstack/react-query'
import { XIcon } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { SubmitEvent } from 'react'
import { confirmLeaving } from '#/components/candidate-stepper.tsx'
import { takeSecondClick } from '#/components/click-beside.ts'
import {
  FieldShell,
  FormError,
  NativeSelectField,
  SubmitButton,
  errorMessage,
} from '#/components/form.tsx'
import { PlusIcon } from '#/components/icons.tsx'
import {
  MoveButtons,
  dataShown,
  moved,
  movedButton,
  rowOf,
  useListFocus,
} from '#/components/sortable-row.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import type { ChosenScorecard } from '#/lib/application.ts'
import { scorecardsQuery } from '#/lib/functions/scorecards.ts'
import {
  MAX_TRAITS,
  noTraits,
  scorecardChanged,
  traitsSchema,
} from '#/lib/jobs.ts'

/** One field. The id keeps it apart from the others while it moves. */
type Row = {
  id: string
  text: string
  /** Gets the focus when it appears. */
  isNew?: boolean
}

let made = 0
/** Counts, because browsers offer `crypto.randomUUID` only over HTTPS. */
const toRow = (text: string, isNew = false): Row => ({
  id: `trait-${++made}`,
  text,
  isNew,
})

/** Props for a form that Escape closes. The browser takes the focus away from the
 * button that is off while the form is saved, and Escape would then do nothing. */
export function useFocusWhileSaving(saving: boolean) {
  const ref = useRef<HTMLFormElement>(null)
  // After `SubmitButton` has seen that it had the focus, which it takes back.
  useLayoutEffect(() => {
    if (saving && document.activeElement?.matches('body, :disabled')) {
      ref.current?.focus({ preventScroll: true })
    }
  }, [saving])
  return { ref, tabIndex: saving ? -1 : undefined }
}

const inputOf = (id: string) => `${rowOf(id)} input`

/** For a scorecard's traits on one line. */
export const traitsLine = (traits: string[]) => traits.join(', ')

/** The traits of a scorecard in the settings, or of a stage of a job. */
export function TraitsEditor({
  label,
  note,
  traits,
  busy,
  save,
  forStage = false,
  onSave,
  onCancel,
}: {
  /** Such as "Traits of Skills interview". */
  label: string
  note?: string
  /** What the server has now. */
  traits: string[]
  /** While something else is saved. */
  busy: boolean
  /** What the button says. */
  save: string
  /** A stage can be without traits, and start from a scorecard of the settings. */
  forStage?: boolean
  /** Throws what went wrong. `original` is what the change was made to. */
  onSave: (traits: string[], original: string[]) => Promise<void>
  onCancel: () => void
}) {
  const noteId = useId()
  const [rows, setRows] = useState(() =>
    // Always somewhere to type.
    (traits.length > 0 ? traits : ['']).map((text, index) =>
      toRow(text, index === 0),
    ),
  )
  /** The scorecard that the fields were filled with, until they are changed. */
  const [startedFrom, setStartedFrom] = useState('')
  const [original, setOriginal] = useState(traits)
  const latest = useRef(traits)
  useEffect(() => {
    latest.current = traits
  }, [traits])
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const focusWhileSaving = useFocusWhileSaving(saving)
  const { root, setFocus } = useListFocus(false)
  const filledIn = rows.map(({ text }) => text.trim()).filter(Boolean)
  const isChanged = JSON.stringify(filledIn) !== JSON.stringify(original)

  function change(next: Row[], from = '') {
    setRows(next)
    setStartedFrom(from)
    setErrors({})
    setFormError('')
  }
  const move = (index: number, by: 1 | -1) => () => {
    const ids = rows.map(({ id }) => id)
    change(
      moved(ids, index, by).map((id) => rows.find((row) => row.id === id)!),
    )
    // At once: a moment later the person can have gone on to another button.
    setFocus(movedButton(ids[index]!, by))
  }
  function remove(index: number) {
    const next = rows.filter((_, at) => at !== index)
    change(next)
    const near = next[index] ?? next.at(-1)
    // At once, as in `move`.
    setFocus([near ? inputOf(near.id) : '[data-add-trait]'])
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || busy) return
    const form = event.currentTarget
    const filled = rows.filter(({ text }) => text.trim())
    const { data, error } = traitsSchema.safeParse(
      filled.map(({ text }) => text),
    )
    const found: typeof errors = {}
    for (const { path, message } of error?.issues ?? []) {
      const row = filled[Number(path[0])]
      if (row) found[row.id] ??= message
    }
    setErrors(found)
    setFormError('')
    const wrong = rows.find(({ id }) => found[id])
    if (wrong) {
      form.querySelector<HTMLElement>(inputOf(wrong.id))?.focus()
      return
    }
    if (!data) return
    if (data.length === 0 && !forStage) {
      setFormError(noTraits)
      form.querySelector<HTMLElement>('[data-item] input')?.focus()
      return
    }
    takeSecondClick()
    if (JSON.stringify(data) === JSON.stringify(original)) return onCancel()
    setSaving(true)
    try {
      await onSave(data, original)
    } catch (failed) {
      const message = errorMessage(failed)
      if (message === scorecardChanged) {
        setOriginal(latest.current)
        setFormError(`${message} If you save again, yours replaces theirs.`)
      } else setFormError(message)
    }
    setSaving(false)
  }

  const isFull = rows.length >= MAX_TRAITS
  return (
    <form
      {...focusWhileSaving}
      method="post"
      noValidate
      data-saving={saving ? '' : undefined}
      aria-label={label}
      aria-describedby={note ? noteId : undefined}
      onSubmit={submit}
      onKeyDown={(event) => {
        // In the menu, Escape closes the menu.
        if (
          event.key === 'Escape' &&
          !event.nativeEvent.isComposing &&
          !(event.target instanceof HTMLSelectElement) &&
          // What is being saved goes on.
          (saving || !isChanged || confirmLeaving())
        ) {
          onCancel()
        }
      }}
      className="max-w-lg min-w-0 flex-[1_1_260px] outline-none"
    >
      <div
        ref={root}
        data-unsaved={isChanged ? '' : undefined}
        className="flex flex-col gap-4"
      >
        {note && (
          <p
            id={noteId}
            className="text-[15px] leading-[1.45] text-muted-foreground"
          >
            {note}
          </p>
        )}
        {forStage && (
          <ScorecardMenu
            label="Start from"
            name="start"
            none="Choose a scorecard"
            value={startedFrom}
            disabled={saving}
            setFocus={setFocus}
            onChoose={(chosen) => {
              if (!chosen) return
              change(
                chosen.traits.map((text) => toRow(text)),
                chosen.id,
              )
            }}
          />
        )}
        <div>
          {rows.length > 0 && (
            <ol className="flex flex-col gap-2 pb-3">
              {rows.map((row, index) => (
                <TraitField
                  key={row.id}
                  row={row}
                  number={index + 1}
                  isFirst={index === 0}
                  isLast={index === rows.length - 1}
                  readOnly={saving}
                  error={errors[row.id]}
                  onChange={(text) =>
                    change(
                      rows.map((other) =>
                        other === row ? { ...row, text } : other,
                      ),
                    )
                  }
                  onMove={(by) => move(index, by)}
                  onRemove={() => remove(index)}
                />
              ))}
            </ol>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button
              data-add-trait
              type="button"
              variant="secondary"
              size="sm"
              disabled={isFull || saving}
              onClick={() => change([...rows, toRow('', true)])}
            >
              <PlusIcon />
              Add trait
            </Button>
            <p role="status" className="text-[15px] text-muted-foreground">
              {isFull && `A scorecard has at most ${MAX_TRAITS} traits.`}
            </p>
          </div>
        </div>
        <FormError>{formError}</FormError>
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
      </div>
    </form>
  )
}

function TraitField({
  row: { id, text, isNew },
  number,
  isFirst,
  isLast,
  readOnly,
  error,
  onChange,
  onMove,
  onRemove,
}: {
  row: Row
  number: number
  isFirst: boolean
  isLast: boolean
  readOnly: boolean
  error?: string
  onChange: (text: string) => void
  onMove: (by: 1 | -1) => () => void
  onRemove: () => void
}) {
  return (
    <li data-item={id}>
      <FieldShell
        label={`Trait ${number}`}
        name="trait"
        error={error}
        action={
          <div className="flex items-center">
            <div data-move>
              <MoveButtons
                upLabel={`Move trait ${number} up`}
                downLabel={`Move trait ${number} down`}
                onUp={isFirst || readOnly ? undefined : onMove(-1)}
                onDown={isLast || readOnly ? undefined : onMove(1)}
              />
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="text-muted-foreground"
              aria-label={`Remove trait ${number}`}
              disabled={readOnly}
              onClick={onRemove}
            >
              <XIcon />
            </Button>
          </div>
        }
      >
        {(props) => (
          <Input
            {...props}
            autoComplete="off"
            autoFocus={isNew}
            readOnly={readOnly}
            value={text}
            onChange={(event) => onChange(event.target.value)}
          />
        )}
      </FieldShell>
    </li>
  )
}

/** The scorecards from the settings to choose from. */
export function ScorecardMenu({
  label,
  name,
  none,
  choices = (offered) => offered,
  stays = false,
  value,
  disabled,
  setFocus,
  onChoose,
}: {
  label: string
  name: string
  /** What the first choice says, which is none of them. */
  none: string
  /** Leaves some out, or adds one that the settings do not offer any more. `all`
   * is what they have, once it is loaded. */
  choices?: (
    offered: ChosenScorecard[],
    all: ChosenScorecard[] | undefined,
  ) => ChosenScorecard[]
  /** Also without choices: it can have the focus when the last one goes. */
  stays?: boolean
  /** Its id, or empty for none. */
  value: string
  disabled?: boolean
  setFocus: (next: string[]) => void
  onChoose: (chosen: ChosenScorecard | null) => void
}) {
  const { data, isError, refetch } = useQuery(scorecardsQuery)
  const [retrying, setRetrying] = useState(false)
  useLayoutEffect(() => {
    if (!retrying) return
    // Once the result is on the screen. The button is gone if it worked.
    return () => {
      // Not from somewhere else. A dialog takes it when the button goes.
      if (
        document.activeElement?.matches('body, [role=dialog], [data-retry]')
      ) {
        setFocus(['[data-retry]', 'select', 'input'])
      }
    }
  }, [retrying, setFocus])
  if (!data && (isError || retrying)) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <FormError>The scorecards could not be loaded.</FormError>
        <Button
          data-retry
          type="button"
          variant="outline"
          size="sm"
          aria-disabled={retrying}
          className="aria-disabled:opacity-50"
          onClick={async () => {
            if (retrying) return
            setRetrying(true)
            await refetch()
            await dataShown()
            setRetrying(false)
          }}
        >
          Try again
        </Button>
      </div>
    )
  }
  const offered = choices(data?.filter(isOffered) ?? [], data)
  if (data && offered.length === 0 && !stays) return null
  return (
    <div className="max-w-80">
      <NativeSelectField
        label={label}
        name={name}
        disabled={disabled}
        value={value}
        onChange={(event) =>
          onChoose(offered.find(({ id }) => id === event.target.value) ?? null)
        }
      >
        <option value="">{data || value ? none : 'Loading…'}</option>
        {offered.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </NativeSelectField>
    </div>
  )
}

/** Whether a stage can get this scorecard from the settings. */
export const isOffered = (item: { archived: boolean; traits: string[] }) =>
  !item.archived && item.traits.length > 0
