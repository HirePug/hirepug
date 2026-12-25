import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { errorMessage } from '#/components/form.tsx'
import { DownIcon, LockIcon, UpIcon } from '#/components/icons.tsx'

/** `ids` with the item at `index` moved one place up or down. */
export function moved(ids: string[], index: number, by: 1 | -1): string[] {
  const next = [...ids]
  next.splice(index + by, 0, ...next.splice(index, 1))
  return next
}

const arrow =
  'flex size-11 items-center justify-center rounded-full hover:bg-tint disabled:pointer-events-none disabled:text-[#B4C1CE]'

/**
 * The up and down buttons at the start of a list row, or a lock for a row
 * that stays in place. Leave a handler out to disable its button.
 */
export function MoveButtons({
  upLabel,
  downLabel,
  locked,
  onUp,
  onDown,
}: {
  upLabel: string
  downLabel: string
  locked?: boolean
  onUp?: () => void
  onDown?: () => void
}) {
  return (
    <div className="flex w-[92px] shrink-0 items-center">
      {locked ? (
        <span className="flex w-[92px] justify-center text-muted-foreground">
          <LockIcon />
        </span>
      ) : (
        <>
          <button
            type="button"
            className={arrow}
            aria-label={upLabel}
            disabled={!onUp}
            onClick={onUp}
          >
            <UpIcon className="size-5" />
          </button>
          <button
            type="button"
            className={arrow}
            aria-label={downLabel}
            disabled={!onDown}
            onClick={onDown}
          >
            <DownIcon className="size-5" />
          </button>
        </>
      )}
    </div>
  )
}

type Note = { text: string; undo?: () => Promise<unknown> }

/**
 * Runs changes to a list that save at once. What happened shows in a
 * note, with a way to undo it when that is possible. `queryKey` is the list's.
 */
export function useListChanges(queryKey: string[]) {
  const queryClient = useQueryClient()
  const [note, setNote] = useState<Note>()
  const [busy, setBusy] = useState(false)
  async function run(
    change: () => Promise<unknown>,
    text: string,
    undo?: () => Promise<unknown>,
  ) {
    setBusy(true)
    let failed: unknown
    try {
      await change()
    } catch (error) {
      failed = error ?? new Error()
    }
    // Reload first, so the note never appears next to outdated data.
    await queryClient.invalidateQueries({ queryKey })
    setBusy(false)
    setNote(failed ? { text: errorMessage(failed) } : { text, undo })
    return !failed
  }
  return {
    note,
    busy,
    say: (text?: string) => setNote(text ? { text } : undefined),
    run,
    undo: async () => {
      if (busy || !note?.undo) return
      const { undo } = note
      if (await run(undo, '')) setNote(undefined)
    },
  }
}

/** The note of `useListChanges`. */
export function ListNote({
  note,
  canUndo,
  onUndo,
  quietUndo,
  className = '',
}: {
  note?: Note
  /** False while something else is going on, such as an edit. */
  canUndo: boolean
  onUndo: () => void
  /** A plain button instead of a blue pill, as on the application form. */
  quietUndo?: boolean
  className?: string
}) {
  return (
    <div
      role="status"
      className={`flex min-h-[52px] flex-wrap items-center gap-3 self-start rounded-[26px] py-0 pr-1 pl-[18px] [overflow-wrap:anywhere] ${note ? 'bg-tint' : ''} ${className}`}
    >
      {note && <span className="py-1.5">{note.text}</span>}
      {note?.undo && canUndo && (
        <button
          type="button"
          onClick={onUndo}
          className={`min-h-11 rounded-full font-semibold text-link ${quietUndo ? 'px-3.5 hover:bg-tint-strong' : 'bg-tint-strong px-[18px] hover:bg-[#c9e0f8]'}`}
        >
          Undo
        </button>
      )}
    </div>
  )
}
