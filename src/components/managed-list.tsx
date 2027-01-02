import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import type { z } from 'zod'
import { sayNotSaved } from '#/components/actions.tsx'
import { AddressForm } from '#/components/address-form.tsx'
import {
  useFormSave,
  useUnsavedQuestion,
  wantsToStay,
} from '#/components/candidate-stepper.tsx'
import {
  EventTemplateForm,
  detailsLine,
} from '#/components/event-template-form.tsx'
import { useIsOpen } from '#/components/form.tsx'
import { PlusIcon } from '#/components/icons.tsx'
import { EmptyState } from '#/components/page.tsx'
import { SearchBox } from '#/components/search-box.tsx'
import {
  DragHandle,
  ListNote,
  MoveButtons,
  dataShown,
  keepNoteRoom,
  moved,
  movedButton,
  rowOf,
  stillAtUndo,
  useListChanges,
  useListFocus,
  useRowDrag,
} from '#/components/sortable-row.tsx'
import { TraitsEditor, traitsLine } from '#/components/traits-editor.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { formatAddress } from '#/lib/address.ts'
import type { Address } from '#/lib/address.ts'
import type { EventTemplateDetails } from '#/lib/interviews.ts'

export type ManagedItem = {
  id: string
  name: string
  archived: boolean
  /** One of HirePug's own, which can only be renamed. */
  system: boolean
  /** How many applications, jobs or people have it. One in use cannot be deleted.
   * Null for who may not know. */
  inUse: number | null
  /** Only locations have one. */
  address?: Address
  /** Only scorecards have them. */
  traits?: string[]
  /** Only event templates have them. */
  details?: EventTemplateDetails
}

/** What is being typed right now. */
type Mode =
  | { kind: 'add' }
  | {
      kind: 'rename' | 'address' | 'traits' | 'details'
      id: string
      name: string
    }

// Where the focus can go after a change.
const addButton = '[data-add]'
const undoButton = '[role=status] button'
const nameInput = '[data-name]'
/** The field for the name of a new item, or for a new name of the one with `id`. */
const nameOf = (id = '') => `[data-name="${id}"]`
/** What the note says of a new item. */
const added = (name: string) => `${name} added.`
/** The start of a row's own controls, or of its name while it is typed. */
const inRow = (id: string) => `${rowOf(id)} :is([data-rename], ${nameInput})`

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
  system,
  add,
  rename,
  saveAddress,
  saveTraits,
  saveDetails,
  reorder,
  archive,
  remove,
}: {
  /** What to load again after a change. */
  queryKey: string[]
  /** In order, the archived ones after the others. */
  items: ManagedItem[]
  /** Such as "reason". */
  noun: string
  /** An example of a name. */
  placeholder: string
  nameSchema: z.ZodType<string>
  /** Shown when nothing is active. */
  empty: { title: string; text: ReactNode }
  /** What to say above the system items, if there are any. */
  system?: { title: string; text: string }
  /** Adds to the end, unless undoing a deletion. Returns the id. */
  add: (item: {
    name: string
    index?: number
    archived?: boolean
    address?: Address
    traits?: string[]
    details?: EventTemplateDetails
  }) => Promise<string>
  rename: (id: string, name: string) => Promise<unknown>
  /** For locations: each item then shows its address, and a way to edit it. */
  saveAddress?: (id: string, address: Address) => Promise<unknown>
  /** For scorecards: the same for their traits. `original` is what the change was
   * made to. */
  saveTraits?: (
    id: string,
    traits: string[],
    original: string[],
  ) => Promise<unknown>
  /** For event templates: the same for what an interview starts with. */
  saveDetails?: (
    id: string,
    details: EventTemplateDetails,
    original: EventTemplateDetails,
  ) => Promise<unknown>
  reorder: (ids: string[]) => Promise<unknown>
  /** Archives, or restores to the end or to `index`. */
  archive: (id: string, archived: boolean, index?: number) => Promise<unknown>
  remove: (id: string) => Promise<unknown>
}) {
  const changes = useListChanges(queryKey)
  const [mode, setMode] = useState<Mode>()
  const [draft, setDraft] = useState('')
  // What is wrong with the name being typed. A new object each time, so that
  // the same text scrolls into view again.
  const [error, setError] = useState<{ text: string }>()
  const [savingName, setSavingName] = useState(false)
  // About a row that someone else deleted while it was being edited. Not
  // in the note, which is about the person's own changes.
  const [lost, setLost] = useState<string>()
  const [q, setQ] = useState('')
  // After a change, or else what stands at the end of the list.
  const { root, setFocus, focusOn } = useListFocus(
    changes.busy,
    addButton,
    nameInput,
  )
  // The item that the note is about.
  const changed = useRef('')
  const isOpenPage = useIsOpen()
  const askDuring = useFormSave()
  useUnsavedQuestion()

  const active = items.filter((item) => !item.system && !item.archived)
  const archived = items.filter((item) => !item.system && item.archived)
  const ids = active.map((item) => item.id)
  // What Undo finds when the list was loaded again after the change.
  const latestIds = useRef(ids)
  useEffect(() => {
    latestIds.current = ids
  })
  const search = q.trim().toLowerCase()
  /** After a save. Not what someone typed in the search meanwhile. */
  const clearSearch = () => setQ((now) => (now === q ? '' : now))
  /** Whether the address, the traits or the details of this item are open. */
  const hasForm = (item: ManagedItem) =>
    mode !== undefined &&
    mode.kind !== 'add' &&
    mode.kind !== 'rename' &&
    mode.id === item.id
  const matches = (item: ManagedItem) =>
    item.name.toLowerCase().includes(search) ||
    // Otherwise what is being typed would be gone.
    hasForm(item)

  const start = (next: Mode, text = '') => {
    if (wantsToStay()) return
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
  /** Says in the note why a change was refused, unless the news that someone
   * else deleted the row says it already. */
  const sayRefused = (message: string) => {
    if (!root.current?.querySelector('[data-lost]')) changes.say(message)
  }
  /** Says at the field why its name was refused, or in the note if the field
   * is no longer there. */
  const refuse = (field: string) => async (message: string) => {
    await dataShown()
    if (!isOpenPage(root.current))
      return sayNotSaved(`${draft.trim()} was not saved.`, message)
    if (!root.current?.querySelector(field)) return sayRefused(message)
    setError({ text: message })
    setFocus([field])
  }
  const run = (...change: Parameters<typeof changes.run>) => {
    setLost(undefined)
    return changes.run(...change)
  }

  /** Saves a name that was typed, which goes on when the page is left. */
  async function saveName(
    change: () => Promise<unknown>,
    text: string,
    undo: (() => Promise<unknown>) | undefined,
    field: string,
  ) {
    setSavingName(true)
    const done = await run(() => askDuring(change), text, undo, refuse(field))
    setSavingName(false)
    return done
  }

  /** Saves what was typed in the form of a row, then closes it. */
  async function saveForm(
    { id, name }: ManagedItem,
    what: 'Address' | 'Traits' | 'Details',
    change: () => Promise<unknown>,
    close: () => void,
  ) {
    const list = root.current
    let refused = ''
    const done = await run(
      () => askDuring(change),
      `${what} of ${name} saved.`,
      undefined,
      (message) => (refused = message),
    )
    await dataShown()
    const isOpen = list?.querySelector(`${rowOf(id)} form`)
    if (done) {
      if (isOpen) close()
      return
    }
    if (!isOpenPage(list)) {
      const verb = what === 'Address' ? 'was' : 'were'
      sayNotSaved(
        `The ${what.toLowerCase()} of ${name} ${verb} not saved.`,
        refused,
      )
    }
    // Closed meanwhile, or someone else deleted the row.
    else if (!isOpen) sayRefused(refused)
    throw new Error(refused)
  }

  async function saveNew() {
    const name = checkName(nameOf())
    if (!name || changes.busy) return
    let id = ''
    const done = await saveName(
      async () => {
        id = await add({ name })
      },
      added(name),
      () => remove(id),
      nameOf(),
    )
    if (!done) return
    changed.current = id
    // It may not match the search.
    clearSearch()
    if (!saveTraits) return stop(addButton)
    // Without traits it is of no use yet. Unless they pressed Cancel meanwhile.
    setMode((now) => (now?.kind === 'add' ? { kind: 'traits', id, name } : now))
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
  const shownSystem = items.filter((item) => item.system && matches(item))

  const move = (id: string, by: 1 | -1) => async () => {
    await saveOrder(moved(ids, ids.indexOf(id), by), id)
    void focusOn(...movedButton(id, by))
  }

  const actions = (item: ManagedItem) => {
    const { id, name } = item
    /** Its old place: after the nearest one above it that is still there. */
    const index = () => {
      const above = ids.slice(0, ids.indexOf(id))
      const now = latestIds.current
      const nearest = above.filter((other) => now.includes(other)).at(-1)
      return nearest ? now.indexOf(nearest) + 1 : 0
    }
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
          disabled={changes.busy}
          onClick={() => start({ kind: 'rename', id, name }, name)}
        >
          Rename
        </Button>
        {saveAddress && (
          <Button
            data-address
            variant="ghost"
            size="sm"
            className="px-3.5 text-link"
            aria-label={`Edit address of ${name}`}
            disabled={changes.busy}
            onClick={() => start({ kind: 'address', id, name })}
          >
            Edit address
          </Button>
        )}
        {saveTraits && (
          <Button
            data-traits
            variant="ghost"
            size="sm"
            className="px-3.5 text-link"
            aria-label={`Edit traits of ${name}`}
            disabled={changes.busy}
            onClick={() => start({ kind: 'traits', id, name })}
          >
            Edit traits
          </Button>
        )}
        {saveDetails && (
          <Button
            data-details
            variant="ghost"
            size="sm"
            className="px-3.5 text-link"
            aria-label={`Edit details of ${name}`}
            disabled={changes.busy}
            onClick={() => start({ kind: 'details', id, name })}
          >
            Edit details
          </Button>
        )}
        {!item.system && (
          // Together, so that "Delete" is never alone on a line.
          <div className="flex">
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
                      () => archive(id, false, index()),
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
                        index: index(),
                        archived: item.archived,
                        address: item.address,
                        traits: item.traits,
                        details: item.details,
                      })
                    },
                  ),
              )}
          </div>
        )}
      </>
    )
  }

  // One more button, so all of them are on a line of their own, below the name.
  const onOwnLine = Boolean(saveAddress || saveTraits || saveDetails)

  /** What every row shows, after the buttons to move it. */
  const content = (item: ManagedItem) => {
    const { id, name } = item
    const close = () => stop(`${rowOf(id)} [data-rename]`)
    async function save() {
      const next = checkName(nameOf(id))
      if (!next || changes.busy) return
      if (next === name) return close()
      const done = await saveName(
        () => rename(id, next),
        `${name} is now called ${next}.`,
        undefined,
        nameOf(id),
      )
      if (!done) return
      if (!next.toLowerCase().includes(search)) clearSearch()
      close()
    }
    if (mode?.kind === 'rename' && mode.id === id) {
      return (
        <NameInput
          field={id}
          label={`New name for ${name}`}
          saved={name}
          saving={savingName}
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
    if (saveAddress && mode?.kind === 'address' && mode.id === id) {
      const closeAddress = () => {
        // Otherwise the row would be gone, and the focus with it.
        if (!name.toLowerCase().includes(search)) clearSearch()
        stop(`${rowOf(id)} [data-address]`)
      }
      return (
        <AddressForm
          name={name}
          address={item.address}
          busy={changes.busy}
          onCancel={closeAddress}
          onSave={(address) =>
            saveForm(
              item,
              'Address',
              () => saveAddress(id, address),
              closeAddress,
            )
          }
        />
      )
    }
    if (saveTraits && mode?.kind === 'traits' && mode.id === id) {
      const closeTraits = () => {
        // Otherwise the row would be gone, and the focus with it.
        if (!name.toLowerCase().includes(search)) clearSearch()
        stop(`${rowOf(id)} [data-traits]`)
      }
      return (
        <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-2 py-2">
          <p className="text-[17px] font-semibold wrap-anywhere">{name}</p>
          <TraitsEditor
            label={`Traits of ${name}`}
            traits={item.traits ?? []}
            busy={changes.busy}
            save="Save traits"
            onCancel={closeTraits}
            onSave={(traits, original) =>
              saveForm(
                item,
                'Traits',
                () => saveTraits(id, traits, original),
                closeTraits,
              )
            }
          />
        </div>
      )
    }
    if (
      saveDetails &&
      item.details &&
      mode?.kind === 'details' &&
      mode.id === id
    ) {
      const closeDetails = () => {
        // Otherwise the row would be gone, and the focus with it.
        if (!name.toLowerCase().includes(search)) clearSearch()
        stop(`${rowOf(id)} [data-details]`)
      }
      return (
        <EventTemplateForm
          name={name}
          details={item.details}
          busy={changes.busy}
          onCancel={closeDetails}
          onSave={(details, original) =>
            saveForm(
              item,
              'Details',
              () => saveDetails(id, details, original),
              closeDetails,
            )
          }
        />
      )
    }
    return (
      <>
        <span className="min-w-0 flex-[1_1_120px] text-[17px] font-semibold [overflow-wrap:anywhere]">
          {name}
          {saveAddress && (
            <span className="block text-[15px] font-normal text-muted-foreground">
              {(item.address && formatAddress(item.address)) || 'No address'}
            </span>
          )}
          {item.traits && (
            <span className="block text-[15px] font-normal text-muted-foreground">
              {traitsLine(item.traits) || 'No traits yet'}
            </span>
          )}
          {item.details && (
            <span className="block text-[15px] font-normal text-muted-foreground">
              {detailsLine(item.details)}
            </span>
          )}
        </span>
        <span
          className={`whitespace-nowrap text-muted-foreground sm:min-w-20 sm:text-right ${
            // Clear of the first button, which can come after it on a phone.
            onOwnLine ? '' : 'max-sm:mr-2.5'
          }`}
        >
          In use: {item.inUse}
        </span>
        <div
          // On a phone, narrower buttons make up for the room beside the number.
          className={`flex flex-wrap max-sm:-ml-3 max-sm:[&_button]:px-3 ${
            onOwnLine
              ? `basis-full sm:-ml-3.5 ${item.archived ? '' : 'sm:pl-[148px]'}`
              : 'sm:flex-[0_0_256px]'
          }`}
        >
          {actions(item)}
        </div>
      </>
    )
  }
  const rowClass =
    'flex min-h-[68px] flex-wrap items-center gap-x-3 gap-y-1 py-1.5'

  /** Items below the list, which have no order to change. */
  const group = (title: string, text: string, rows: ManagedItem[]) =>
    rows.length > 0 && (
      <section aria-label={title}>
        <h3 className="text-[17px] font-bold">{title}</h3>
        <p className="pt-1 pb-3 text-[15px] text-muted-foreground">{text}</p>
        <ul className="border-t border-border">
          {rows.map((item) => (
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
    )

  const cancelAdd = () => stop(addButton)
  const adder =
    mode?.kind === 'add' ? (
      <NameInput
        label={`Name of the new ${noun}`}
        placeholder={placeholder}
        saving={savingName}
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
        disabled={changes.busy}
        onClick={() => start({ kind: 'add' })}
      >
        <PlusIcon />
        Add {noun}
      </Button>
    )

  // In sight on a long list, and out of the way when it is empty or when it
  // would hide rows during a drag.
  const floating = (changes.note || lost) && !drag.dragging

  // Someone else deleted the row being edited, so its field is gone.
  if (
    mode &&
    mode.kind !== 'add' &&
    !items.some((item) => item.id === mode.id)
  ) {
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
      {search &&
        shown.length + shownArchived.length + shownSystem.length === 0 && (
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
        <EmptyState
          title={archived.length > 0 ? `No active ${noun}s` : empty.title}
        >
          {empty.text}
        </EmptyState>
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
                  <div
                    data-move
                    // Beside the name, not halfway down the form.
                    className={`flex items-center ${hasForm(item) ? 'self-start' : ''}`}
                  >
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
      {group(
        'Archived',
        'No longer offered, but still shown where they were used.',
        shownArchived,
      )}
      {system && group(system.title, system.text, shownSystem)}
      <div
        ref={keepNoteRoom}
        data-table-note={floating ? '' : undefined}
        data-lost={lost ? '' : undefined}
        // Clicks go through the empty part, next to the shorter message.
        className={`pointer-events-none flex flex-col self-start *:pointer-events-auto ${floating ? 'sticky bottom-4 z-10' : ''}`}
      >
        <ListNote
          note={lost ? { text: lost } : undefined}
          canUndo={false}
          className={lost ? 'mb-2 shadow-md' : 'min-h-0!'}
        />
        <ListNote
          note={changes.note}
          // Or it would delete the scorecard whose traits are being typed.
          canUndo={
            changes.canUndo &&
            !(
              mode?.kind === 'traits' && changes.note?.text === added(mode.name)
            )
          }
          onUndo={async () => {
            setLost(undefined)
            if ((await changes.undo()) && stillAtUndo()) {
              const id = changed.current
              // A row with an open form only has its arrows.
              void focusOn(inRow(id), ...movedButton(id, -1))
            }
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
  saved = '',
  saving,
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
  /** The name so far. */
  saved?: string
  saving: boolean
  value: string
  onChange: (value: string) => void
  onKeyDown: (event: KeyboardEvent) => void
  error?: { text: string }
  /** The buttons. */
  children: ReactNode
}) {
  const errorId = useId()
  const explanation = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (error) explanation.current?.scrollIntoView({ block: 'nearest' })
  }, [error])
  return (
    <div
      // The page asks before it drops the name, see `useUnsavedQuestion`.
      data-form
      data-saving={saving ? '' : undefined}
      className="flex flex-[1_1_260px] flex-wrap items-start gap-2 py-2"
    >
      <div className="grid max-w-80 flex-[1_1_200px] gap-1.5">
        <Input
          data-name={field}
          data-unsaved={value.trim() === saved ? undefined : ''}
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
          ref={explanation}
          id={errorId}
          role="alert"
          className="text-[15px] leading-[1.45] font-semibold [overflow-wrap:anywhere] text-destructive empty:hidden"
        >
          {error?.text}
        </p>
      </div>
      <div className="flex min-h-12 items-center gap-2">{children}</div>
    </div>
  )
}
