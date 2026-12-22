import type { ReactNode } from 'react'
import { noteClass } from '#/components/slug-field.tsx'
import type { FieldNote } from '#/components/slug-field.tsx'
import { Button } from '#/components/ui/button.tsx'

/** Save and Discard under a settings form, with how things stand. */
export function SaveBar({
  ready,
  dirty,
  pending,
  onSave,
  onDiscard,
  note,
  label = 'Save changes',
  children,
  className = '',
}: {
  /** Whether there is something valid to save. */
  ready: boolean
  dirty: boolean
  pending?: boolean
  onSave: () => void
  onDiscard: () => void
  note?: FieldNote
  label?: string
  /** More buttons after Discard. */
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-3 ${className}`}>
      <Button
        type="button"
        className="px-6"
        disabled={!ready || pending}
        onClick={onSave}
      >
        {label}
      </Button>
      {dirty && (
        <Button type="button" variant="outline" onClick={onDiscard}>
          Discard
        </Button>
      )}
      {children}
      <span role="status" className={noteClass(note?.loud)}>
        {note?.text}
      </span>
    </div>
  )
}

/** A pill that stays pressed, as in the redesign's filters and choices. */
export function Chip({
  on,
  onClick,
  children,
}: {
  on: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`min-h-12 rounded-full border-[1.5px] px-[18px] font-semibold ${on ? 'border-primary bg-tint-strong' : 'border-input bg-background hover:bg-tint'}`}
    >
      {children}
    </button>
  )
}
