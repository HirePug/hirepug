import { useHydrated } from '@tanstack/react-router'
import { XIcon } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, SubmitEvent } from 'react'
import { z } from 'zod'
import { sayNotSaved, useOutcome } from '#/components/actions.tsx'
import {
  useFormSave,
  useUnsavedQuestion,
} from '#/components/candidate-stepper.tsx'
import { takeSecondClick } from '#/components/click-beside.ts'
import {
  Field,
  FormError,
  SubmitButton,
  TextareaField,
  errorMessage,
  useIsOpen,
} from '#/components/form.tsx'
import { PlusIcon, UploadIcon } from '#/components/icons.tsx'
import { Photo } from '#/components/page-sections.tsx'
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
import { Button } from '#/components/ui/button.tsx'
import { Switch } from '#/components/ui/switch.tsx'
import {
  reorderSections,
  saveSection,
  saveVideo,
  switchSection,
  uploadPhoto,
} from '#/lib/functions/page-sections.ts'
import { detectImage } from '#/lib/image-type.ts'
import {
  MAX_PHOTO_BYTES,
  listSchemas,
  pageSections,
  photoTooLarge,
  sectionChanged,
  wrongPhotoType,
} from '#/lib/page-sections.ts'
import type {
  GalleryImage,
  ListSection,
  PageSection,
  Perk,
  Person,
  SectionType,
} from '#/lib/page-sections.ts'
import { videoAddress } from '#/lib/video.ts'

const editButton = (type: SectionType) => `${rowOf(type)} [data-edit]`

/** The sections of the careers page, or of a job that has its own. */
export function PageSectionsEditor({
  jobId,
  sections,
  queryKey,
  isPublic,
  onUnsaved,
  onEditing,
}: {
  /** Null for the careers page. */
  jobId: string | null
  sections: PageSection[]
  /** What to load again after a change. */
  queryKey: string[]
  /** Whether the public sees these sections, now that a save is done: `saved` is
   * what the server said then, and `since` is when it began. Always, without it. */
  isPublic?: (saved: boolean, since: number) => Promise<boolean>
  /** Gets whether a form has unsaved changes. */
  onUnsaved?: (unsaved: boolean) => void
  /** Gets whether a form is open. */
  onEditing?: (editing: boolean) => void
}) {
  const hydrated = useHydrated()
  const changes = useListChanges(queryKey)
  const { root, focusOn } = useListFocus(changes.busy)
  const isOpenPage = useIsOpen()
  /** The sections with an open form, and whether it starts with a new entry. */
  const [open, setOpen] = useState<
    Partial<Record<SectionType, 'edit' | 'add'>>
  >({})
  const isEditing = Object.values(open).some(Boolean)
  // Not useEffect: the list can go away with its last form, in one step.
  useLayoutEffect(() => {
    onEditing?.(isEditing)
    return () => onEditing?.(false)
  }, [isEditing, onEditing])
  useUnsavedQuestion()
  const saveForm = useFormSave()
  const sayOutcome = useOutcome(queryKey)
  // A switch shows at once, before the server has it.
  const [turned, setTurned] = useState<Partial<Record<SectionType, boolean>>>(
    {},
  )
  // One after the other, so that the last press is what stays.
  const switching = useRef<Promise<unknown>>(Promise.resolve())
  const movedSection = useRef<SectionType>(undefined)

  const types = sections.map(({ type }) => type)
  const toTypes = (ids: string[]) =>
    ids.flatMap((id) => types.filter((type) => type === id))
  const drag = useRowDrag(types, saveOrder)
  const floating = changes.note && !drag.dragging

  async function turn(type: SectionType, enabled: boolean) {
    setTurned((all) => ({ ...all, [type]: enabled }))
    const turning = switching.current.then(() =>
      changes.run(
        () => switchSection({ data: { jobId, type, enabled } }),
        `The ${pageSections[type].label} section is ${enabled ? 'on' : 'off'}.`,
      ),
    )
    switching.current = turning
    await turning
    if (switching.current === turning) setTurned({})
  }

  function saveOrder(next: string[], id: string) {
    const [type] = toTypes([id])
    if (!type) return Promise.resolve(false)
    movedSection.current = type
    return changes.run(
      () => reorderSections({ data: { jobId, types: toTypes(next) } }),
      `${pageSections[type].label} moved to place ${next.indexOf(id) + 1} of ${next.length}.`,
      () => reorderSections({ data: { jobId, types } }),
    )
  }
  const move = (type: SectionType, by: 1 | -1) => async () => {
    await saveOrder(moved(types, types.indexOf(type), by), type)
    // Unless the person went on to something else.
    if (document.activeElement?.matches('body, :disabled'))
      void focusOn(...movedButton(type, by))
  }

  const close = (type: SectionType) => {
    setOpen((now) => ({ ...now, [type]: undefined }))
    void focusOn(editButton(type))
  }

  /** Saves what was typed in the form of a section, then closes it. */
  async function save(
    type: SectionType,
    /** Returns whether the public sees these sections. */
    send: () => Promise<boolean>,
    isRemoved?: boolean,
  ) {
    const { label } = pageSections[type]
    const list = root.current
    let refused = ''
    const since = Date.now()
    const { pathname } = window.location
    let saved = true
    const told = { text: '', isPublic: true }
    const done = await changes.run(
      () =>
        saveForm(async () => {
          saved = await send()
        }),
      async () => {
        if (isPublic) {
          told.isPublic = await isPublic(saved, since)
          await dataShown()
        }
        // Only the switch puts it on the page. It can be pressed during the save.
        const isOff = list?.querySelector(
          `${rowOf(type)} [role=switch][aria-checked=false]`,
        )
        told.text = `${label} ${isRemoved ? 'removed' : 'saved'}.`
        if (isRemoved) return told.text
        if (!told.isPublic)
          told.text +=
            " It is not public, because this job shows the careers page's sections."
        else if (isOff) told.text += ' Switch it on to show it.'
        return told.text
      },
      undefined,
      (message) => (refused = message),
    )
    const tellElsewhere = () => {
      changes.say()
      sayOutcome(told.text, since)
    }
    // The list, and its note, go away with the last form.
    if (done && !told.isPublic) tellElsewhere()
    await dataShown()
    const isOpen = list?.querySelector(`${rowOf(type)} form`)
    if (done) {
      if (isOpen) close(type)
      await dataShown()
      // Also when the form was closed during the save, or the page could not be
      // loaded again after a choice. Not on another page.
      if (
        told.isPublic &&
        !list?.isConnected &&
        window.location.pathname === pathname
      )
        tellElsewhere()
      return
    }
    if (!isOpenPage(list))
      sayNotSaved(`The section ${label} was not saved.`, refused)
    // Closed meanwhile.
    else if (!isOpen) changes.say(refused)
    throw new Error(refused)
  }

  const saveList = (section: ListSection, original: ListSection) =>
    save(section.type, () =>
      saveSection({ data: { jobId, section, original } }),
    )

  const upload = async (photo: File) => {
    if (photo.size > MAX_PHOTO_BYTES) throw new Error(photoTooLarge)
    const start = new Uint8Array(await photo.slice(0, 8).arrayBuffer())
    if (!detectImage(start)) throw new Error(wrongPhotoType)
    const form = new FormData()
    form.set('photo', photo)
    if (jobId) form.set('jobId', jobId)
    return uploadPhoto({ data: form })
  }

  const formOf = (section: PageSection) => {
    const { type } = section
    const shared = {
      startsWithNew: open[type] === 'add',
      busy: changes.busy,
      onUnsaved,
      onCancel: () => close(type),
    }
    switch (type) {
      case 'team':
        return (
          <SectionForm
            {...shared}
            type={type}
            saved={section.content}
            blank={blankPerson}
            schema={listSchemas.team}
            onSave={(content, original) =>
              saveList({ type, content }, { type, content: original })
            }
            fields={(props) => <PersonFields {...props} upload={upload} />}
          />
        )
      case 'perks':
        return (
          <SectionForm
            {...shared}
            type={type}
            saved={section.content}
            blank={blankPerk}
            schema={listSchemas.perks}
            onSave={(content, original) =>
              saveList({ type, content }, { type, content: original })
            }
            fields={(props) => <PerkFields {...props} />}
          />
        )
      case 'gallery':
        return (
          <SectionForm
            {...shared}
            type={type}
            saved={section.content}
            blank={blankImage}
            schema={listSchemas.gallery}
            onSave={(content, original) =>
              saveList({ type, content }, { type, content: original })
            }
            fields={(props) => <ImageFields {...props} upload={upload} />}
          />
        )
      case 'video':
        return (
          <SectionForm
            {...shared}
            type={type}
            saved={section.content.map(({ address }) => ({ address }))}
            blank={blankVideo}
            schema={videoForm}
            onSave={([video = blankVideo], [original = blankVideo]) =>
              save(
                type,
                () =>
                  saveVideo({
                    data: {
                      jobId,
                      address: video.address,
                      original: original.address,
                    },
                  }),
                !video.address,
              )
            }
            fields={(props) => <VideoFields {...props} />}
          />
        )
    }
  }

  return (
    <div ref={root} className="flex flex-col">
      <ol className="border-t-[1.5px] border-foreground">
        {toTypes(drag.order).map((type, index) => {
          const section = sections.find((other) => other.type === type)!
          const { label, entry, one, entries } = pageSections[type]
          const count = section.content.length
          const enabled = turned[type] ?? section.enabled
          const { className, ...rest } = drag.row(type)
          return (
            <li
              key={type}
              data-item={type}
              className={`border-b border-border ${className}`}
              {...rest}
            >
              <div className="flex min-h-[72px] flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                <div data-move className="flex items-center">
                  <DragHandle
                    disabled={!hydrated || changes.busy}
                    {...drag.handle(type)}
                  />
                  <MoveButtons
                    upLabel={`Move ${label} up`}
                    downLabel={`Move ${label} down`}
                    onUp={
                      index > 0 && hydrated && !changes.busy
                        ? move(type, -1)
                        : undefined
                    }
                    onDown={
                      index < types.length - 1 && hydrated && !changes.busy
                        ? move(type, 1)
                        : undefined
                    }
                  />
                </div>
                <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-0.5">
                  <h3 className="text-[17px] font-semibold">{label}</h3>
                  <p className="text-[15px] leading-[1.45] text-muted-foreground">
                    {count === 0
                      ? `No ${entries} yet.${enabled ? ` This section does not show until it has ${one}.` : ''}`
                      : `${count} ${count === 1 ? entry : entries}`}
                  </p>
                </div>
                <div
                  className={`flex items-center gap-2 ${open[type] ? 'max-sm:-ml-2' : 'max-sm:-ml-3.5'}`}
                >
                  {!open[type] && (
                    <Button
                      data-edit
                      variant="ghost"
                      size="sm"
                      className="px-3.5 text-link"
                      aria-label={count === 0 ? undefined : `Edit ${label}`}
                      // A form opened during a save would start with the old values.
                      disabled={!hydrated || changes.busy}
                      onClick={() => {
                        changes.say()
                        setOpen({
                          ...open,
                          [type]: count === 0 ? 'add' : 'edit',
                        })
                      }}
                    >
                      {count === 0 ? (
                        <>
                          <PlusIcon />
                          Add {entry}
                        </>
                      ) : (
                        'Edit'
                      )}
                    </Button>
                  )}
                  {/* As large as a finger needs. The outline is around all of it. */}
                  <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-full px-2 text-[15px] font-semibold has-focus-visible:outline-3 has-focus-visible:-outline-offset-3 has-focus-visible:outline-ring">
                    <span>
                      Show<span className="sr-only"> {label}</span>
                    </span>
                    <Switch
                      checked={enabled}
                      disabled={!hydrated}
                      onCheckedChange={(next) => void turn(type, next)}
                      className="focus-visible:border-transparent focus-visible:ring-0"
                    />
                  </label>
                </div>
              </div>
              {open[type] && (
                <div className="mb-3.5 rounded-[14px] bg-tint px-3 py-4 sm:px-[18px]">
                  {formOf(section)}
                </div>
              )}
            </li>
          )
        })}
      </ol>
      <div
        ref={keepNoteRoom}
        data-table-note={floating ? '' : undefined}
        // Clicks go through the empty part, next to the shorter message.
        className={`pointer-events-none mt-4 flex flex-col self-start *:pointer-events-auto ${floating ? 'sticky bottom-4 z-10' : ''}`}
      >
        <ListNote
          note={changes.note}
          canUndo={changes.canUndo}
          onUndo={async () => {
            const type = movedSection.current
            if ((await changes.undo()) && type && stillAtUndo())
              void focusOn(...movedButton(type, -1))
          }}
          className={floating ? 'shadow-md' : ''}
        />
      </div>
    </div>
  )
}

/** One entry of a form. The id keeps it apart from the others while it moves. */
type Row<T> = { id: string; entry: T }

type FieldsProps<T> = {
  entry: T
  /** By field. */
  errors?: Partial<Record<string, string>>
  readOnly: boolean
  /** Can be called late: what was typed meanwhile stays. */
  onChange: (changes: Partial<T>) => void
  /** Nothing is saved until this is done. */
  waitFor: <TResult>(work: Promise<TResult>) => Promise<TResult>
}

let made = 0

/** What is in one section: add, remove, change and move entries, then save. Of a
 * section with at most one, only its fields. */
function SectionForm<T extends object>({
  type,
  saved,
  blank,
  startsWithNew,
  busy,
  schema,
  fields,
  onSave,
  onUnsaved,
  onCancel,
}: {
  type: SectionType
  /** What the server has now. */
  saved: T[]
  blank: T
  startsWithNew: boolean
  /** While something else is saved. */
  busy: boolean
  schema: z.ZodType<T[]>
  fields: (props: FieldsProps<T>) => ReactNode
  /** Throws what went wrong. */
  onSave: (content: T[], original: T[]) => Promise<void>
  onUnsaved?: (unsaved: boolean) => void
  onCancel: () => void
}) {
  const { label, entry: noun, entries, max } = pageSections[type]
  const isSingle = max === 1
  const newRow = () => ({ id: `new-${type}-${++made}`, entry: blank })
  // Empty until something is changed, so that the form follows what someone else
  // saves. `original` is what the change was made to.
  const [draft, setDraft] = useState<
    { rows: Row<T>[]; original: T[] } | undefined
  >(() =>
    startsWithNew && !isSingle
      ? { rows: [newRow()], original: saved }
      : undefined,
  )
  const { rows, original } = draft ?? {
    rows: (isSingle && saved.length === 0 ? [blank] : saved).map(
      (entry, at) => ({ id: `${type}-${at}`, entry }),
    ),
    original: saved,
  }
  const latest = useRef(saved)
  useEffect(() => {
    latest.current = saved
  }, [saved])
  /** By row, then by field. */
  const [errors, setErrors] = useState<Record<string, Record<string, string>>>(
    {},
  )
  const [formError, setFormError] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  /** How many photos are on their way. */
  const [waiting, setWaiting] = useState(0)
  const { root, setFocus } = useListFocus(false)
  const firstField = (id?: string) =>
    `${id ? rowOf(id) : ''} ${
      // A person's photo is optional, so their name comes first.
      type === 'gallery'
        ? '[name=photo]'
        : ':is(input:not([type=file]), textarea)'
    }`

  function change(edit: (now: Row<T>[]) => Row<T>[]) {
    setDraft((now = { rows, original }) => ({ ...now, rows: edit(now.rows) }))
    setErrors({})
    setFormError('')
  }
  function add() {
    const row = newRow()
    change((now) => [...now, row])
    setFocus([firstField(row.id)])
  }
  // The form opens at a press, which goes on in its first field.
  useEffect(() => setFocus([firstField()]), [setFocus])

  const isBlank = (entry: T) => JSON.stringify(entry) === JSON.stringify(blank)
  const isChanged =
    waiting > 0 ||
    JSON.stringify(
      rows.flatMap(({ entry }) => (isBlank(entry) ? [] : [entry])),
    ) !== JSON.stringify(original)
  useEffect(() => {
    // Another form can have changes too. Also once this one is gone.
    const tell = () =>
      onUnsaved?.(document.querySelector('main form [data-unsaved]') !== null)
    tell()
    return tell
  }, [isChanged, onUnsaved])

  const move = (index: number, by: 1 | -1) => () => {
    const ids = rows.map(({ id }) => id)
    change((now) =>
      moved(ids, index, by).flatMap(
        (id) => now.find((row) => row.id === id) ?? [],
      ),
    )
    // At once: a moment later the person can have gone on to another button.
    setFocus(movedButton(ids[index]!, by))
  }
  function remove(index: number) {
    const near = rows[index + 1] ?? rows[index - 1]
    const { id } = rows[index]!
    change((now) => now.filter((row) => row.id !== id))
    setFocus([near ? `${rowOf(near.id)} [data-remove]` : '[data-add-entry]'])
    // The one of the next entry can be under the pointer now.
    takeSecondClick()
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isSaving || busy || waiting > 0) return
    const form = event.currentTarget
    const { data, error } = schema.safeParse(rows.map(({ entry }) => entry))
    if (error) {
      const found: typeof errors = {}
      for (const { path, message } of error.issues) {
        const [at, field] = path
        const row = rows[Number(at)]
        if (row) (found[row.id] ??= {})[String(field)] ??= message
        else setFormError(message)
      }
      setErrors(found)
      const [first] = rows.flatMap(({ id }) =>
        Object.keys(found[id] ?? {}).map(
          (field) => `${rowOf(id)} [name=${field}]`,
        ),
      )
      if (first) form.querySelector<HTMLElement>(first)?.focus()
      return
    }
    takeSecondClick()
    const content = isSingle ? data.filter((entry) => !isBlank(entry)) : data
    if (JSON.stringify(content) === JSON.stringify(original)) return onCancel()
    setErrors({})
    setFormError('')
    setIsSaving(true)
    try {
      await onSave(content, original)
    } catch (failed) {
      const message = errorMessage(failed)
      if (message === sectionChanged) {
        setDraft({ rows, original: latest.current })
        setFormError(`${message} If you save again, yours replaces theirs.`)
      } else setFormError(message)
    }
    setIsSaving(false)
  }

  const fieldsOf = ({ id, entry }: Row<T>) =>
    fields({
      entry,
      errors: errors[id],
      readOnly: isSaving,
      onChange: (changes) =>
        change((now) =>
          now.map((row) =>
            row.id === id ? { id, entry: { ...row.entry, ...changes } } : row,
          ),
        ),
      waitFor: async (work) => {
        // From here on the form no longer follows what is saved.
        change((now) => now)
        setWaiting((count) => count + 1)
        try {
          return await work
        } finally {
          setWaiting((count) => count - 1)
        }
      },
    })

  const isFull = rows.length >= max
  const title = `${noun[0]!.toUpperCase()}${noun.slice(1)}`
  return (
    <form
      method="post"
      noValidate
      data-saving={isSaving ? '' : undefined}
      aria-label={label}
      onSubmit={submit}
    >
      <div
        ref={root}
        // The page asks before it drops them, see `useUnsavedQuestion`.
        data-unsaved={isChanged ? '' : undefined}
        className="flex flex-col gap-4"
      >
        {isSingle &&
          rows.map((row) => (
            <div key={row.id} data-item={row.id}>
              {fieldsOf(row)}
            </div>
          ))}
        {!isSingle && rows.length > 0 && (
          <ol className="flex flex-col gap-3">
            {rows.map(({ id, entry }, index) => (
              <li
                key={id}
                data-item={id}
                className="rounded-[14px] bg-background px-3.5 pt-1.5 pb-4"
              >
                <div role="group" aria-label={`${title} ${index + 1}`}>
                  <div className="flex items-center justify-between gap-x-3">
                    <span className="font-semibold">
                      {title} {index + 1}
                    </span>
                    <div className="flex items-center">
                      <div data-move>
                        <MoveButtons
                          upLabel={`Move ${noun} ${index + 1} up`}
                          downLabel={`Move ${noun} ${index + 1} down`}
                          onUp={
                            index > 0 && !isSaving ? move(index, -1) : undefined
                          }
                          onDown={
                            index < rows.length - 1 && !isSaving
                              ? move(index, 1)
                              : undefined
                          }
                        />
                      </div>
                      <Button
                        data-remove
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="text-muted-foreground"
                        aria-label={`Remove ${noun} ${index + 1}`}
                        disabled={isSaving}
                        onClick={() => remove(index)}
                      >
                        <XIcon />
                      </Button>
                    </div>
                  </div>
                  {fieldsOf({ id, entry })}
                </div>
              </li>
            ))}
          </ol>
        )}
        {!isSingle && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button
              data-add-entry
              type="button"
              variant="secondary"
              size="sm"
              disabled={isFull || isSaving}
              onClick={add}
            >
              <PlusIcon />
              Add {noun}
            </Button>
            <p role="status" className="text-[15px] text-muted-foreground">
              {isFull && `A section has at most ${max} ${entries}.`}
            </p>
          </div>
        )}
        <FormError>{formError}</FormError>
        <div className="flex flex-wrap items-center gap-2">
          <SubmitButton pending={isSaving || busy || waiting > 0} size="sm">
            Save {label.toLowerCase()}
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

const blankPerson: Person = { name: '', role: '', photo: null }

function PersonFields({
  entry: { name, role, photo },
  errors,
  readOnly,
  onChange,
  waitFor,
  upload,
}: FieldsProps<Person> & {
  /** Stores a photo and returns its id. */
  upload: (photo: File) => Promise<string>
}) {
  return (
    <div className="flex flex-col gap-4">
      <PhotoField
        name={name}
        photo={photo}
        disabled={readOnly}
        upload={(file) => waitFor(upload(file))}
        onChange={(next) => onChange({ photo: next })}
      />
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field
          label="Name"
          name="name"
          autoComplete="off"
          error={errors?.name}
          readOnly={readOnly}
          value={name}
          onChange={(event) => onChange({ name: event.target.value })}
        />
        <Field
          label="Role (optional)"
          name="role"
          autoComplete="off"
          error={errors?.role}
          readOnly={readOnly}
          value={role}
          onChange={(event) => onChange({ role: event.target.value })}
        />
      </div>
    </div>
  )
}

const blankImage: GalleryImage = { photo: '', description: '' }

function ImageFields({
  entry: { photo, description },
  errors,
  readOnly,
  onChange,
  waitFor,
  upload,
}: FieldsProps<GalleryImage> & {
  /** Stores an image and returns its id. */
  upload: (photo: File) => Promise<string>
}) {
  return (
    <div className="flex flex-col gap-4">
      <PhotoField
        noun="image"
        name=""
        photo={photo || null}
        size="h-[72px] w-24"
        required
        problem={errors?.photo}
        disabled={readOnly}
        upload={(file) => waitFor(upload(file))}
        onChange={(next) => onChange({ photo: next ?? '' })}
      />
      <TextareaField
        label="Description of the image"
        name="description"
        rows={2}
        hint="Read out to people who cannot see it."
        error={errors?.description}
        readOnly={readOnly}
        value={description}
        onChange={(event) => onChange({ description: event.target.value })}
      />
    </div>
  )
}

const blankVideo = { address: '' }
const videoForm = z.array(z.object({ address: videoAddress }))

const VideoFields = ({
  entry: { address },
  errors,
  readOnly,
  onChange,
}: FieldsProps<typeof blankVideo>) => (
  <Field
    label="Video address"
    name="address"
    inputMode="url"
    autoComplete="off"
    hint={
      <span role="status">
        {readOnly && address.trim()
          ? 'Saving the video…'
          : 'A YouTube or Vimeo link.'}
      </span>
    }
    error={errors?.address}
    readOnly={readOnly}
    value={address}
    onChange={(event) => onChange({ address: event.target.value })}
  />
)

/** Stores a photo as soon as it is chosen. It counts once the form is saved. */
function PhotoField({
  noun = 'photo',
  name,
  photo,
  size = 'size-16 text-xl',
  required,
  problem,
  disabled,
  upload,
  onChange,
}: {
  noun?: 'photo' | 'image'
  name: string
  photo: string | null
  /** Of the preview. */
  size?: string
  required?: boolean
  /** Why the form is not saved. */
  problem?: string
  disabled: boolean
  upload: (photo: File) => Promise<string>
  onChange: (photo: string | null) => void
}) {
  const errorId = useId()
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [isUploading, setIsUploading] = useState(false)
  // Which choice is the last one: only that one counts.
  const last = useRef(0)

  async function choose(file: File) {
    const mine = ++last.current
    setError('')
    setIsUploading(true)
    let failed = ''
    let id: string | undefined
    try {
      id = await upload(file)
    } catch (reason) {
      failed = errorMessage(reason)
    }
    if (last.current !== mine) return
    if (id) onChange(id)
    setError(failed)
    setIsUploading(false)
  }

  const shownError = problem || error
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Photo name={name} photo={photo} size={size} />
      <div className="flex min-w-0 flex-[1_1_170px] flex-col items-start gap-1.5">
        <div className="flex flex-wrap gap-2">
          <label
            aria-disabled={disabled}
            className="relative flex h-11 cursor-pointer items-center gap-2 rounded-full bg-tint-strong px-[18px] pl-3.5 font-semibold text-link focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-ring hover:bg-[#c9e0f8] aria-disabled:cursor-default aria-disabled:opacity-60"
          >
            <UploadIcon />
            {photo ? 'Replace' : 'Choose'} {noun}
            <input
              ref={input}
              name="photo"
              type="file"
              accept="image/png,image/jpeg"
              aria-invalid={problem ? true : undefined}
              aria-describedby={errorId}
              disabled={disabled}
              className="sr-only"
              onChange={({ currentTarget }) => {
                const [file] = currentTarget.files ?? []
                // Or choosing the same file again would do nothing.
                currentTarget.value = ''
                if (file) void choose(file)
              }}
            />
          </label>
          {photo && !required && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="px-3.5 text-muted-foreground"
              disabled={disabled}
              onClick={() => {
                last.current++
                setError('')
                setIsUploading(false)
                onChange(null)
                // This button goes away.
                input.current?.focus({ preventScroll: true })
              }}
            >
              Remove {noun}
            </Button>
          )}
        </div>
        <p
          id={errorId}
          role="status"
          className={`text-[15px] leading-[1.45] ${shownError ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}
        >
          {isUploading
            ? `Uploading the ${noun}…`
            : shownError ||
              `PNG or JPEG, up to 5\u00a0MB.${required ? '' : ' Optional.'}`}
        </p>
      </div>
    </div>
  )
}

const blankPerk: Perk = { title: '', text: '' }

function PerkFields({
  entry: { title, text },
  errors,
  readOnly,
  onChange,
}: FieldsProps<Perk>) {
  return (
    <div className="flex flex-col gap-4">
      <Field
        label="Title"
        name="title"
        autoComplete="off"
        error={errors?.title}
        readOnly={readOnly}
        value={title}
        onChange={(event) => onChange({ title: event.target.value })}
      />
      <TextareaField
        label="Text (optional)"
        name="text"
        rows={2}
        error={errors?.text}
        readOnly={readOnly}
        value={text}
        onChange={(event) => onChange({ text: event.target.value })}
      />
    </div>
  )
}
