import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import type { z } from 'zod'
import { PlusIcon } from '#/components/icons.tsx'
import { EmptyState } from '#/components/page.tsx'
import { SearchBox } from '#/components/search-box.tsx'
import {
  DragHandle,
  ListNote,
  MoveButtons,
  moved,
  useListChanges,
  useRowDrag,
} from '#/components/sortable-row.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'

export type ManagedItem = {
  id: string
  name: string
  archived: boolean
  /** How many applications have it. One in use cannot be deleted. */
  inUse: number
}

/** What is being typed right now. */
type Mode = { kind: 'add' } | { kind: 'rename'; id: string; name: string }

// Where the focus can go after a change.
const addButton = '[data-add]'
const undoButton = '[role=status] button'
const nameInput = '[data-name]'
/** The field for the name of a new item, or for a new name of the one with `id`. */
const nameOf = (id = '') => `[data-name="${id}"]`
const row = (id: string) => `[data-item="${id}"]`
/** The start of a row's own controls, or of its name while it is typed. */
const inRow = (id: string) => `${row(id)} :is([data-rename], ${nameInput})`

/**
 * A list that a company manages in the settings: add, rename, reorder, archive
 * and delete, with a search. Changes are saved as they are made.
 */
export function ManagedList({
  queryKey,
  items,
  noun,
  placeholder,
  nameSchema,
  empty,
  add,
  rename,
  reorder,
  archive,
  remove,
}: {
  /** What to load again after a change. */
  queryKey: string[]
  /** In order, the archived ones last. */
  items: ManagedItem[]
  /** Such as "reason". */
  noun: string
  /** An example of a name. */
  placeholder: string
  nameSchema: z.ZodType<string>
  /** Shown when nothing is active. */
  empty: { title: string; text: ReactNode }
  /** Adds to the end, unless undoing a deletion. Returns the id. */
  add: (item: {
    name: string
    index?: number
    archived?: boolean
  }) => Promise<string>
  rename: (id: string, name: string) => Promise<unknown>
  reorder: (ids: string[]) => Promise<unknown>
  /** Archives, or restores to the end or to `index`. */
  archive: (id: string, archived: boolean, index?: number) => Promise<unknown>
  remove: (id: string) => Promise<unknown>
}) {
  const changes = useListChanges(queryKey)
  const [mode, setMode] = useState<Mode>()
  const [draft, setDraft] = useState('')
  // What is wrong with the name being typed.
  const [error, setError] = useState<string>()
  // About a row that someone else deleted while its name was being typed. Not
  // in the note, which is about the person's own changes.
  const [lost, setLost] = useState<string>()
  const [q, setQ] = useState('')
  const root = useRef<HTMLDivElement>(null)
  // What gets the focus after a change: the first of these that is there, or
  // else what stands at the end of the list.
  const [focus, setFocus] = useState<string[]>([])
  useEffect(() => {
    if (focus.length === 0) return
    for (const selector of [...focus, addButton, nameInput]) {
      const found = root.current?.querySelector<HTMLElement>(selector)
      if (found) return found.focus()
    }
  }, [focus])
  /** The query announces new data in a timeout, so wait until the page has it. */
  const dataShown = () => new Promise((resolve) => setTimeout(resolve))
  const focusOn = async (...next: string[]) => {
    await dataShown()
    setFocus(next)
  }
  // The item that the note is about.
  const changed = useRef('')

  const active = items.filter((item) => !item.archived)
  const archived = items.filter((item) => item.archived)
  const ids = active.map((item) => item.id)
  const search = q.trim().toLowerCase()
  const matches = (item: ManagedItem) =>
    item.name.toLowerCase().includes(search)

  const start = (next: Mode, text = '') => {
    setMode(next)
    setDraft(text)
    setError(undefined)
    setLost(undefined)
    changes.say()
  }
  const stop = (...next: string[]) => {
    setMode(undefined)
    setError(undefined)
    void focusOn(...next)
  }
  const keys =
    (save: () => void, cancel: () => void) => (event: KeyboardEvent) => {
      // Not the Enter that ends a word in a Japanese or Chinese keyboard.
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) save()
      if (event.key === 'Escape') cancel()
    }
  /** The name typed, or nothing after saying what is wrong with it. */
  const checkName = (field: string) => {
    const parsed = nameSchema.safeParse(draft)
    if (!parsed.success) void refuse(field)(parsed.error.issues[0]!.message)
    return parsed.data
  }
  /** Says at the field why its name was refused, or in the note if the field
   * is no longer there. */
  const refuse = (field: string) => async (message: string) => {
    await dataShown()
    if (!root.current?.querySelector(field)) return changes.say(message)
    setError(message)
    setFocus([field])
  }
  const run = (...change: Parameters<typeof changes.run>) => {
    setLost(undefined)
    return changes.run(...change)
  }

  async function saveNew() {
    const name = checkName(nameOf())
    if (!name || changes.busy) return
    let id = ''
    const done = await run(
      async () => {
        id = await add({ name })
      },
      `${name} added.`,
      () => remove(id),
      refuse(nameOf()),
    )
    if (!done) return
    changed.current = id
    // It may not match the search.
    setQ('')
    stop(addButton)
  }

  async function saveOrder(next: string[], id: string) {
    const { name } = active.find((item) => item.id === id)!
    changed.current = id
    return run(
      () => reorder(next),
      `${name} moved to place ${next.indexOf(id) + 1} of ${next.length}.`,
      () => reorder(ids),
    )
  }
  const drag = useRowDrag(ids, saveOrder)
  const shown = drag.order
    .flatMap((id) => active.find((item) => item.id === id) ?? [])
    .filter(matches)
  const shownArchived = archived.filter(matches)

  const move = (id: string, by: 1 | -1) => async () => {
    await saveOrder(moved(ids, ids.indexOf(id), by), id)
    // The button for the same direction, unless this is now the first or last.
    const button = (at: number) =>
      `${row(id)} [data-move] button:nth-of-type(${at}):enabled`
    void focusOn(...(by < 0 ? [button(1), button(2)] : [button(2), button(1)]))
  }

  const actions = (item: ManagedItem) => {
    const { id, name } = item
    const index = item.archived ? undefined : ids.indexOf(id)
    const button = (
      label: string,
      onClick: () => void,
      className = 'text-muted-foreground',
    ) => (
      <Button
        variant="ghost"
        size="sm"
        className={`px-3.5 ${className}`}
        aria-label={`${label} ${name}`}
        disabled={changes.busy}
        onClick={onClick}
      >
        {label}
      </Button>
    )
    const act = async (...change: Parameters<typeof run>) => {
      changed.current = id
      const done = await run(...change)
      // A name that is being typed in another row stays.
      void focusOn(...(done ? [undoButton] : []), inRow(id))
    }
    return (
      <>
        <Button
          data-rename
          variant="ghost"
          size="sm"
          className="px-3.5 text-link"
          aria-label={`Rename ${name}`}
          onClick={() => start({ kind: 'rename', id, name }, name)}
        >
          Rename
        </Button>
        {item.archived
          ? button(
              'Restore',
              () =>
                void act(
                  () => archive(id, false),
                  `${name} restored.`,
                  () => archive(id, true),
                ),
              'text-link',
            )
          : button(
              'Archive',
              () =>
                void act(
                  () => archive(id, true),
                  `${name} archived.`,
                  () => archive(id, false, index),
                ),
            )}
        {item.inUse === 0 &&
          button(
            'Delete',
            () =>
              void act(
                () => remove(id),
                `${name} deleted.`,
                async () => {
                  // It gets a new id.
                  changed.current = await add({
                    name,
                    index,
                    archived: item.archived,
                  })
                },
              ),
          )}
      </>
    )
  }

  /** What every row shows, after the buttons to move it. */
  const content = (item: ManagedItem) => {
    const { id, name } = item
    const close = () => stop(`${row(id)} [data-rename]`)
    async function save() {
      const next = checkName(nameOf(id))
      if (!next || changes.busy) return
      if (next === name) return close()
      const done = await run(
        () => rename(id, next),
        `${name} is now called ${next}.`,
        undefined,
        refuse(nameOf(id)),
      )
      if (!done) return
      if (!next.toLowerCase().includes(search)) setQ('')
      close()
    }
    if (mode?.kind === 'rename' && mode.id === id) {
      return (
        <NameInput
          field={id}
          label={`New name for ${name}`}
          value={draft}
          onChange={setDraft}
          onKeyDown={keys(save, close)}
          error={error}
        >
          <Button size="sm" disabled={changes.busy} onClick={save}>
            Save name
          </Button>
          <Button variant="ghost" size="sm" className="px-3.5" onClick={close}>
            Cancel
          </Button>
        </NameInput>
      )
    }
    return (
      <>
        <span className="min-w-0 flex-[1_1_120px] text-[17px] font-semibold [overflow-wrap:anywhere]">
          {name}
        </span>
        <span className="text-muted-foreground whitespace-nowrap sm:min-w-20 sm:text-right">
          In use: {item.inUse}
        </span>
        <div className="-ml-3.5 flex flex-wrap sm:ml-0 sm:flex-[0_0_256px]">
          {actions(item)}
        </div>
      </>
    )
  }
  const rowClass =
    'flex min-h-[68px] flex-wrap items-center gap-x-3 gap-y-1 py-1.5'

  const cancelAdd = () => stop(addButton)
  const adder =
    mode?.kind === 'add' ? (
      <NameInput
        label={`Name of the new ${noun}`}
        placeholder={placeholder}
        value={draft}
        onChange={setDraft}
        onKeyDown={keys(saveNew, cancelAdd)}
        error={error}
      >
        <Button size="sm" disabled={changes.busy} onClick={saveNew}>
          Add {noun}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="px-3.5"
          onClick={cancelAdd}
        >
          Cancel
        </Button>
      </NameInput>
    ) : (
      <Button
        data-add
        variant="secondary"
        size="sm"
        onClick={() => start({ kind: 'add' })}
      >
        <PlusIcon />
        Add {noun}
      </Button>
    )

  // Someone else deleted the row being renamed, so its field is gone.
  if (mode?.kind === 'rename' && !items.some((item) => item.id === mode.id)) {
    setMode(undefined)
    setError(undefined)
    setLost(`Someone else deleted "${mode.name}".`)
    setFocus([undoButton])
  }

  return (
    <div ref={root} className="flex flex-col gap-5">
      {items.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <SearchBox label={`Search ${noun}s`} value={q} onSearch={setQ} />
          {search && shown.length > 0 && (
            <p className="text-[15px] text-muted-foreground">
              Clear the search to change the order.
            </p>
          )}
        </div>
      )}
      {search && shown.length + shownArchived.length === 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p role="status" className="[overflow-wrap:anywhere]">
            No {noun}s match "{q.trim()}"
          </p>
          <Button
            variant="ghost"
            size="sm"
            className="px-3.5 text-link"
            onClick={() => {
              setQ('')
              setFocus(['input[type=search]'])
            }}
          >
            Clear search
          </Button>
        </div>
      )}
      {active.length === 0 && !search && (
        <EmptyState title={empty.title}>{empty.text}</EmptyState>
      )}
      <div>
        {shown.length > 0 && (
          <ol className="border-t-[1.5px] border-foreground">
            {shown.map((item) => {
              const { className, ...rest } = drag.row(item.id)
              const index = ids.indexOf(item.id)
              const still = Boolean(search) || changes.busy
              return (
                <li
                  key={item.id}
                  data-item={item.id}
                  className={`border-b border-border ${rowClass} ${className}`}
                  {...rest}
                >
                  <div data-move className="flex items-center">
                    <DragHandle
                      disabled={still || active.length < 2}
                      {...drag.handle(item.id)}
                    />
                    <MoveButtons
                      upLabel={`Move ${item.name} up`}
                      downLabel={`Move ${item.name} down`}
                      onUp={index > 0 && !still ? move(item.id, -1) : undefined}
                      onDown={
                        index < active.length - 1 && !still
                          ? move(item.id, 1)
                          : undefined
                      }
                    />
                  </div>
                  {content(item)}
                </li>
              )
            })}
          </ol>
        )}
        <div className="py-3">{adder}</div>
      </div>
      {shownArchived.length > 0 && (
        <section aria-labelledby="archived">
          <h3 id="archived" className="text-[17px] font-bold">
            Archived
          </h3>
          <p className="pt-1 pb-3 text-[15px] text-muted-foreground">
            No longer offered, but still shown where they were used.
          </p>
          <ul className="border-t border-border">
            {shownArchived.map((item) => (
              <li
                key={item.id}
                data-item={item.id}
                className={`border-b border-border ${rowClass}`}
              >
                {content(item)}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div
        // In sight on a long list, and out of the way when it is empty.
        className={`flex flex-col self-start ${changes.note || lost ? 'sticky bottom-4 z-10' : ''}`}
      >
        <ListNote
          note={lost ? { text: lost } : undefined}
          canUndo={false}
          className={lost ? 'mb-2 pr-[18px]! shadow-md' : 'min-h-0!'}
        />
        <ListNote
          note={changes.note}
          canUndo={!changes.busy}
          onUndo={async () => {
            setLost(undefined)
            await changes.undo()
            void focusOn(inRow(changed.current))
          }}
          className={changes.note ? 'shadow-md' : lost ? 'min-h-0!' : ''}
        />
      </div>
    </div>
  )
}

function NameInput({
  field = '',
  label,
  placeholder,
  value,
  onChange,
  onKeyDown,
  error,
  children,
}: {
  /** The id of the item, or nothing for a new one. */
  field?: string
  label: string
  placeholder?: string
  value: string
  onChange: (value: string) => void
  onKeyDown: (event: KeyboardEvent) => void
  error?: string
  /** The buttons. */
  children: ReactNode
}) {
  const errorId = useId()
  return (
    <div className="flex flex-[1_1_260px] flex-wrap items-start gap-2 py-2">
      <div className="grid max-w-80 flex-[1_1_200px] gap-1.5">
        <Input
          data-name={field}
          aria-label={label}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          placeholder={placeholder}
          autoFocus
          autoComplete="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <p
          id={errorId}
          role="alert"
          className="text-[15px] leading-[1.45] font-semibold [overflow-wrap:anywhere] text-destructive empty:hidden"
        >
          {error}
        </p>
      </div>
      <div className="flex min-h-12 items-center gap-2">{children}</div>
    </div>
  )
}
