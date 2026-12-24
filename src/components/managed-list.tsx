import { useEffect, useRef, useState } from 'react'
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
type Mode = { kind: 'add' } | { kind: 'rename'; id: string }

/**
 * A list that a company manages in the settings: add, rename, reorder, archive
 * and delete, with a search. Changes are saved as they are made.
 */
export function ManagedList({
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
  const changes = useListChanges()
  const [mode, setMode] = useState<Mode>()
  const [draft, setDraft] = useState('')
  const [q, setQ] = useState('')
  const root = useRef<HTMLDivElement>(null)
  // What gets the focus after a change: the first of these that is there.
  const [focus, setFocus] = useState<string[]>([])
  useEffect(() => {
    for (const selector of focus) {
      const found = root.current?.querySelector<HTMLElement>(selector)
      if (found) return found.focus()
    }
  }, [focus])

  const active = items.filter((item) => !item.archived)
  const archived = items.filter((item) => item.archived)
  const ids = active.map((item) => item.id)
  const search = q.trim().toLowerCase()
  const matches = (item: ManagedItem) =>
    item.name.toLowerCase().includes(search)

  const start = (next: Mode, text = '') => {
    setMode(next)
    setDraft(text)
    changes.say()
  }
  const stop = (...next: string[]) => {
    setMode(undefined)
    setFocus(next)
  }
  const keys =
    (save: () => void, cancel: () => void) => (event: KeyboardEvent) => {
      // Not the Enter that ends a word in a Japanese or Chinese keyboard.
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) save()
      if (event.key === 'Escape') cancel()
    }
  /** The name typed, or nothing after saying what is wrong with it. */
  const checkName = () => {
    const { data, error } = nameSchema.safeParse(draft)
    if (error) changes.say(error.issues[0]?.message)
    return data
  }

  const row = (id: string) => `[data-item="${id}"]`
  const addButton = '[data-add]'
  const undoButton = '[role=status] button'

  async function saveNew() {
    const name = checkName()
    if (!name || changes.busy) return
    let id = ''
    const done = await changes.run(
      async () => {
        id = await add({ name })
      },
      `${name} added.`,
      () => remove(id),
    )
    if (!done) return
    // It may not match the search.
    setQ('')
    stop(addButton)
  }

  async function saveOrder(next: string[], id: string) {
    const { name } = active.find((item) => item.id === id)!
    return changes.run(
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
    setFocus(by < 0 ? [button(1), button(2)] : [button(2), button(1)])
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
    const run = async (...change: Parameters<typeof changes.run>) => {
      const done = await changes.run(...change)
      stop(...(done ? [undoButton] : []), `${row(id)} [data-rename]`, addButton)
    }
    return (
      <>
        <Button
          data-rename
          variant="ghost"
          size="sm"
          className="px-3.5 text-link"
          aria-label={`Rename ${name}`}
          onClick={() => start({ kind: 'rename', id }, name)}
        >
          Rename
        </Button>
        {item.archived
          ? button(
              'Restore',
              () =>
                void run(
                  () => archive(id, false),
                  `${name} restored.`,
                  () => archive(id, true),
                ),
              'text-link',
            )
          : button(
              'Archive',
              () =>
                void run(
                  () => archive(id, true),
                  `${name} archived.`,
                  () => archive(id, false, index),
                ),
            )}
        {item.inUse === 0 &&
          button(
            'Delete',
            () =>
              void run(
                () => remove(id),
                `${name} deleted.`,
                () => add({ name, index, archived: item.archived }),
              ),
          )}
      </>
    )
  }

  /** What every row shows, after the buttons to move it. */
  const content = (item: ManagedItem) => {
    const { id, name } = item
    const close = () => stop(`${row(id)} [data-rename]`)
    const cancel = () => {
      changes.say()
      close()
    }
    async function save() {
      const next = checkName()
      if (!next || changes.busy) return
      if (next === name) return cancel()
      const done = await changes.run(
        () => rename(id, next),
        `${name} is now called ${next}.`,
      )
      if (done) close()
    }
    if (mode?.kind === 'rename' && mode.id === id) {
      return (
        <NameInput
          label={`New name for ${name}`}
          value={draft}
          onChange={setDraft}
          onKeyDown={keys(save, cancel)}
        >
          <Button size="sm" disabled={changes.busy} onClick={save}>
            Save name
          </Button>
          <Button variant="ghost" size="sm" className="px-3.5" onClick={cancel}>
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
        <span className="text-muted-foreground sm:flex-[0_0_80px] sm:text-right">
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

  const cancelAdd = () => {
    changes.say()
    stop(addButton)
  }
  const adder =
    mode?.kind === 'add' ? (
      <NameInput
        label={`Name of the new ${noun}`}
        placeholder={placeholder}
        value={draft}
        onChange={setDraft}
        onKeyDown={keys(saveNew, cancelAdd)}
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

  return (
    <div ref={root} className="flex flex-col gap-5">
      {items.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <SearchBox label={`Search ${noun}s`} value={q} onSearch={setQ} />
          {search && (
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
      <ListNote
        note={changes.note}
        canUndo={!mode && !changes.busy}
        onUndo={async () => {
          await changes.undo()
          setFocus([addButton])
        }}
        // In sight on a long list, and out of the way when it is empty.
        className={changes.note ? 'sticky bottom-4 z-10 shadow-md' : ''}
      />
    </div>
  )
}

function NameInput({
  label,
  placeholder,
  value,
  onChange,
  onKeyDown,
  children,
}: {
  label: string
  placeholder?: string
  value: string
  onChange: (value: string) => void
  onKeyDown: (event: KeyboardEvent) => void
  /** The buttons. */
  children: ReactNode
}) {
  return (
    <div className="flex flex-[1_1_260px] flex-wrap items-center gap-2 py-2">
      <Input
        aria-label={label}
        placeholder={placeholder}
        autoFocus
        autoComplete="off"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        className="max-w-80 flex-[1_1_200px]"
      />
      {children}
    </div>
  )
}
