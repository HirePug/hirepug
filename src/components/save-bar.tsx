import { useEffect, useRef } from 'react'
import type { ReactNode, Ref } from 'react'
import { focusAgain, ringRoom } from '#/components/form.tsx'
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
  saveRef,
  children,
  className = '',
}: {
  /** Whether there is something valid to save. */
  ready: boolean
  dirty: boolean
  pending?: boolean
  onSave: () => void
  onDiscard: () => void
  /** `room` is a longer text that it can get when a field loses the focus: with
   * its room kept, a click below the bar still lands. */
  note?: FieldNote & { room?: string }
  label?: string
  /** The Save button. */
  saveRef?: Ref<HTMLButtonElement>
  /** More buttons after Discard. */
  children?: ReactNode
  className?: string
}) {
  // The Save button, if it had the focus when it was pressed.
  const pressed = useRef<HTMLButtonElement>(null)
  const status = useRef<HTMLSpanElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const failed = note?.loud
  useEffect(() => {
    // It lost the focus while it was disabled. After a save that worked it still
    // is, so then this does nothing.
    if (
      !pending &&
      pressed.current &&
      document.activeElement === document.body
    ) {
      focusAgain(pressed.current, failed ? status.current : undefined)
    }
  }, [pending])
  return (
    <div
      ref={bar}
      // The page asks before it drops changes, see `useUnsavedQuestion`.
      data-form
      data-saving={pending ? '' : undefined}
      className={`flex flex-wrap items-center gap-x-4 gap-y-3 ${className}`}
      onBlur={({ target, currentTarget }) => {
        // Not when the person only goes to another window.
        if (target === currentTarget && document.activeElement !== target)
          target.removeAttribute('tabindex')
      }}
    >
      <Button
        ref={saveRef}
        type="button"
        className={`px-6 ${ringRoom}`}
        disabled={!ready || pending}
        onClick={({ currentTarget }) => {
          pressed.current =
            document.activeElement === currentTarget ? currentTarget : null
          onSave()
        }}
      >
        {label}
      </Button>
      {dirty && (
        <Button
          data-unsaved
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => {
            // This button goes away, and Save is disabled then: Tab goes on from
            // here. Only now, or a click beside a button would take the focus.
            bar.current?.setAttribute('tabindex', '-1')
            bar.current?.focus({ preventScroll: true })
            onDiscard()
          }}
        >
          Discard
        </Button>
      )}
      {children}
      <div className="grid *:[grid-area:1/1]">
        <span ref={status} role="status" className={noteClass(note?.loud)}>
          {note?.text}
        </span>
        {note?.room && (
          <span aria-hidden className={`invisible ${noteClass()}`}>
            {note.room}
          </span>
        )}
      </div>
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
