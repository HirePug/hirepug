import { useQueryClient } from '@tanstack/react-query'
import { isNotFound } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import { toast } from 'sonner'
import { errorMessage } from '#/components/form.tsx'
import { DownIcon, DragIcon, LockIcon, UpIcon } from '#/components/icons.tsx'
import { roleRefused } from '#/lib/jobs.ts'

/** `ids` with the item at `index` moved one place up or down. */
export function moved(ids: string[], index: number, by: 1 | -1): string[] {
  const next = [...ids]
  next.splice(index + by, 0, ...next.splice(index, 1))
  return next
}

const arrow =
  'flex size-11 items-center justify-center rounded-full hover:bg-tint disabled:pointer-events-none disabled:text-(--idle-icon)'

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

/** Finds a row by its `data-item`. */
export const rowOf = (id: string) => `[data-item="${CSS.escape(id)}"]`

/**
 * Where the focus goes after `MoveButtons` in a `data-move` moved a row: the
 * button for the same direction, unless the row is now the first or last. Not one
 * of a list inside the row.
 */
export const movedButton = (id: string, by: 1 | -1) =>
  (by < 0 ? [1, 2] : [2, 1]).map(
    (at) =>
      `${rowOf(id)} [data-move] button:nth-of-type(${at}):enabled:not(${rowOf(id)} [data-item] *)`,
  )

/** After Undo: whether the person did not go on to something else than its
 * button, which goes away. */
export const stillAtUndo = () =>
  document.activeElement?.matches('body, [role=status] button')

/** The query announces new data in a timeout, so wait until the page has it. */
export const dataShown = () => new Promise((resolve) => setTimeout(resolve))

/** Where Tab scrolls to: above the note, which is 16px above the bottom of the
 * screen, with 8px for the outline. */
const setNoteRoom = (note: HTMLElement) =>
  document.documentElement.style.setProperty(
    '--note-room',
    `${note.getBoundingClientRect().height + 24}px`,
  )

/** Scrolls the page only as far as needed to show all of `control`, above the
 * note that floats at the end of `list`. */
function reveal(control: HTMLElement, list: HTMLElement) {
  const note = list.querySelector<HTMLElement>('[data-table-note]')
  // It can just have become taller, which `keepNoteRoom` hears a moment later,
  // so a quick Tab would go behind it.
  if (note) setNoteRoom(note)
  // It is in sight already.
  if (note?.contains(control)) return
  const { top, bottom } = control.getBoundingClientRect()
  // The note is 16px above the bottom of the screen. A message that stays is
  // above it.
  const covered = document.documentElement.matches('[data-message-stays]')
    ? parseFloat(
        document.documentElement.style.getPropertyValue('--message-top'),
      )
    : 0
  const end =
    window.innerHeight - Math.max(covered, note ? note.offsetHeight + 16 : 0)
  // With 8px for the outline, which the note would cover. A message has room
  // around it already.
  if (top < 0) window.scrollBy(0, top - 8)
  else if (bottom > end - (note && !covered ? 8 : 0))
    window.scrollBy(0, bottom - end + 8)
}

/** For the ref of the box of a note that floats 16px above the bottom of the
 * screen. What gets the focus then scrolls to above it, see `src/styles.css`. */
export function keepNoteRoom(note: HTMLElement | null) {
  if (!note) return
  const observer = new ResizeObserver(() => setNoteRoom(note))
  observer.observe(note)
  return () => {
    observer.disconnect()
    document.documentElement.style.removeProperty('--note-room')
  }
}

/**
 * Moves the focus after a change to a list in `root`: to the first of the
 * selectors that is there, or else of `fallback`. Not while the list is `busy`,
 * when its buttons are disabled, and never out of a field someone is using.
 */
export function useListFocus(busy: boolean, ...fallback: string[]) {
  const root = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState<string[]>([])
  useEffect(() => {
    if (busy || focus.length === 0) return
    // Only this request: a newer one can be waiting already.
    setFocus((now) => (now === focus ? [] : now))
    if (document.activeElement?.matches('input, select, textarea')) return
    for (const selector of [...focus, ...fallback]) {
      const found = root.current?.querySelector<HTMLElement>(selector)
      if (!root.current || !found) continue
      // The browser would put it in the middle of the screen.
      found.focus({ preventScroll: true })
      return reveal(found, root.current)
    }
  }, [busy, focus])
  return {
    root,
    setFocus,
    focusOn: async (...next: string[]) => {
      await dataShown()
      setFocus(next)
    },
  }
}

type Drag = {
  id: string
  /** From the top of the row to where it was grabbed. */
  grabbed: number
  /** How far the row is from its place. */
  offset: number
  /** The place it would get among the other rows. */
  to: number
  /** Where the pointer was. */
  y?: number
}

/**
 * Lets people drag the rows of a list by a handle, with a mouse or a finger.
 * `ids` are the rows in order, `onDrop` saves a new order. Keep `MoveButtons`
 * next to the handle, for everyone who cannot drag.
 */
export function useRowDrag(
  ids: string[],
  onDrop: (ids: string[], id: string) => Promise<unknown>,
) {
  const [drag, setDrag] = useState<Drag>()
  // The new order, until the saved one arrives.
  const [dropped, setDropped] = useState<string[]>()
  const rows = useRef(new Map<string, HTMLElement>())
  // Not `drag`: a quick release comes before the last move is drawn.
  const latest = useRef<Drag>(undefined)
  const order = dropped ?? ids
  const from = drag ? order.indexOf(drag.id) : -1

  /** Where the dragged row is now, and which place it would get. */
  function follow(event: PointerEvent): Drag | undefined {
    const row = drag && rows.current.get(drag.id)
    if (!row) return
    const others = order.flatMap((id) => {
      const other = id === drag.id ? undefined : rows.current.get(id)
      return other ? [other] : []
    })
    const { height } = row.getBoundingClientRect()
    const top = event.clientY - drag.grabbed
    const to = others.filter((other) => {
      const box = other.getBoundingClientRect()
      return box.top + box.height / 2 < top + height / 2
    }).length
    // Scrolls when the row is dragged past the edge of the screen.
    if (to !== drag.to) {
      others[to > drag.to ? to : to - 1]?.scrollIntoView({ block: 'nearest' })
    }
    // Measured again, because the list may have scrolled.
    const place = row.getBoundingClientRect().top - drag.offset
    return { ...drag, offset: top - place, to, y: event.clientY }
  }

  async function drop(event: PointerEvent) {
    // Another mouse button, after the drop.
    if (!drag) return
    // The last move may have scrolled the list under the pointer. The row still
    // lands where the line was.
    const last =
      latest.current?.y === event.clientY ? latest.current : follow(event)
    setDrag(undefined)
    if (!last || last.to === from) return
    const next = order.filter((id) => id !== last.id)
    next.splice(last.to, 0, last.id)
    setDropped(next)
    await onDrop(next, last.id)
    setDropped(undefined)
  }

  /** Where the dragged row would land: a line above or below this row. */
  function line(id: string) {
    if (!drag || drag.to === from || id === drag.id) return ''
    const others = order.filter((other) => other !== drag.id)
    if (others[drag.to] === id) return 'shadow-[0_-3px_0_var(--primary)]'
    return drag.to === others.length && others.at(-1) === id
      ? 'shadow-[0_3px_0_var(--primary)]'
      : ''
  }

  return {
    order,
    dragging: drag !== undefined,
    /** Props for the row. */
    row: (id: string) => ({
      ref: (element: HTMLElement | null) => {
        if (element) rows.current.set(id, element)
        else rows.current.delete(id)
      },
      className: drag?.id === id ? 'relative z-10 bg-tint shadow-md' : line(id),
      style:
        drag?.id === id
          ? { transform: `translateY(${drag.offset}px)` }
          : undefined,
    }),
    /** Props for the row's `DragHandle`. */
    handle: (id: string) => ({
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        const row = rows.current.get(id)
        if (!row || !event.isPrimary || event.button !== 0) return
        // Otherwise the browser selects text.
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        const grabbed = event.clientY - row.getBoundingClientRect().top
        latest.current = undefined
        setDrag({ id, grabbed, offset: 0, to: order.indexOf(id) })
      },
      onPointerMove: (event: PointerEvent) => {
        latest.current = follow(event)
        setDrag(latest.current)
      },
      onPointerUp: (event: PointerEvent) => void drop(event),
      onPointerCancel: () => setDrag(undefined),
    }),
  }
}

/** Hidden from screen readers, which have the `MoveButtons`. */
export function DragHandle({
  disabled,
  ...handlers
}: { disabled?: boolean } & Partial<
  ReturnType<ReturnType<typeof useRowDrag>['handle']>
>) {
  return (
    <span
      aria-hidden
      title={disabled ? undefined : 'Drag to reorder'}
      className={`flex size-11 shrink-0 touch-none items-center justify-center rounded-full ${disabled ? 'text-(--idle-icon)' : 'cursor-grab text-muted-foreground hover:bg-tint active:cursor-grabbing'}`}
      {...(disabled ? {} : handlers)}
    >
      <DragIcon className="size-5" />
    </span>
  )
}

type Note = {
  text: string
  undo?: () => Promise<unknown>
  /** The text says why Undo failed. */
  undoFailed?: boolean
}

/** What the server says when an Undo can never work, because the list is not the
 * one that it was for. */
const listChanged =
  /^(The list has changed meanwhile|Someone else changed (this list|these stages|this stage|this scorecard|this automatic email)|This (scorecard|event template) is no longer|This person can't send emails)/

/**
 * Runs changes to a list that save at once. What happened shows in a
 * note, with a way to undo it when that is possible. `queryKey` is the list's.
 */
export function useListChanges(queryKey: string[]) {
  const queryClient = useQueryClient()
  const [note, setNote] = useState<Note>()
  const [state, setState] = useState<'saving' | 'undo failed'>()
  // Which change is the last one.
  const last = useRef(0)
  // A question can be deleted while something else is being saved.
  const underWay = useRef(0)
  function begin() {
    underWay.current++
    setState('saving')
    return ++last.current
  }
  function end() {
    if (--underWay.current === 0) setState(undefined)
  }
  /** Returns whether the list and its note go away, because the viewer may not
   * see or change it. */
  async function reload() {
    await queryClient.invalidateQueries({ queryKey })
    return queryClient
      .getQueryCache()
      .findAll({ queryKey, type: 'active' })
      .some(({ state: { error } }) => isNotFound(error))
  }
  async function run(
    change: () => Promise<unknown>,
    /** A function can look at the page, which then shows the new data. The list is
     * busy until it has answered. */
    text: string | (() => string | Promise<string>),
    undo?: () => Promise<unknown>,
    /** Shows what went wrong somewhere else than in the note. */
    onError?: (message: string) => void,
  ) {
    begin()
    let failed: unknown
    try {
      await change()
    } catch (error) {
      failed = error ?? new Error()
    }
    // Reload first, so the note never appears next to outdated data.
    const gone = await reload()
    let done = typeof text === 'string' ? text : ''
    if (typeof text === 'function') {
      await dataShown()
      if (!failed) done = await text()
    }
    end()
    const message = errorMessage(failed)
    if (failed && (gone || message === roleRefused)) toast.error(message)
    if (failed && onError) {
      setNote(undefined)
      onError(message)
    } else {
      setNote(failed ? { text: message } : { text: done, undo })
    }
    return !failed
  }
  return {
    note,
    busy: state !== undefined,
    /** Not while something is saved. After an Undo that failed, also while the
     * list still loads. */
    canUndo: state !== 'saving',
    say: (text?: string) => setNote(text ? { text } : undefined),
    run,
    /** Returns whether it worked, or was refused because the list has changed.
     * Otherwise the note keeps its button. */
    undo: async (): Promise<false | 'done' | 'refused'> => {
      if (state === 'saving' || !note?.undo) return false
      const { undo } = note
      const mine = begin()
      try {
        await undo()
      } catch (error) {
        const text = errorMessage(error)
        const refused = listChanged.test(text)
        // This message is about what the list shows.
        let gone = refused && (await reload())
        if (last.current !== mine) {
          // The note is for the newer change.
          toast.error(text)
        } else if (refused) {
          setNote({ text })
        } else {
          setNote({ text, undo, undoFailed: true })
          setState('undo failed')
        }
        // After the message, because it can take long without a connection.
        if (!refused) gone = await reload()
        end()
        // They may have tried again, or changed something else.
        if (last.current !== mine) return false
        if (gone || text === roleRefused) toast.error(text)
        return refused && 'refused'
      }
      await reload()
      end()
      // Not the note of a newer change.
      setNote((now) => (now === note ? undefined : now))
      return 'done'
    },
  }
}

/** For the Undo button of a note: it gets the focus back after it failed. */
export function useUndoFocus(note?: { undoFailed?: boolean }) {
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    // Someone can be somewhere else by now.
    if (note?.undoFailed && document.activeElement === document.body) {
      button.current?.focus({ preventScroll: true })
    }
  }, [note])
  return button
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
  onUndo?: () => void
  /** A plain button instead of a blue pill, as on the application form. */
  quietUndo?: boolean
  className?: string
}) {
  const undo = canUndo && note?.undo
  const button = useUndoFocus(note)
  return (
    <div
      role="status"
      className={`flex min-h-[52px] flex-wrap items-center gap-3 self-start rounded-[26px] pl-[18px] [overflow-wrap:anywhere] ${undo ? 'py-1 pr-1' : 'pr-[18px]'} ${note ? 'bg-tint' : ''} ${className}`}
    >
      {note && <span className="py-1.5">{note.text}</span>}
      {undo && (
        <button
          ref={button}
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
