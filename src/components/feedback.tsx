import { useQueryClient } from '@tanstack/react-query'
import { cn } from 'cn'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { toast } from 'sonner'
import {
  ConfirmButton,
  sayNotSaved,
  useAction,
  useRefusalToast,
} from '#/components/actions.tsx'
import {
  FormError,
  SubmitButton,
  TextareaField,
  useForm,
} from '#/components/form.tsx'
import { LockIcon } from '#/components/icons.tsx'
import { Initials } from '#/components/initials.tsx'
import { Section } from '#/components/page.tsx'
import { LocalTime } from '#/components/time.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import { Switch } from '#/components/ui/switch.tsx'
import { evaluationSchema, noteSchema, ratings } from '#/lib/application.ts'
import type { Rating } from '#/lib/application.ts'
import { mentionGroups } from '#/lib/email-templates.ts'
import {
  deleteNote,
  saveEvaluation,
  saveNote,
} from '#/lib/functions/applications.ts'
import type { ApplicationDetails } from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { keysOf } from '#/lib/jobs.ts'

// What the team writes about an application.

/** The accounts of people who left the team still have a name. */
export const personName = (name: string | null) => name ?? 'Deleted user'

type Note = ApplicationDetails['notes'][number]

export function Notes({ application }: { application: ApplicationDetails }) {
  const [editing, setEditing] = useState<string>()
  // The note whose form closed. Its Edit button gets the focus.
  const edited = useRef<string>(undefined)
  // A new key empties the form.
  const [added, setAdded] = useState(0)
  return (
    <div className="grid gap-5">
      <p className="text-[15px] text-muted-foreground">
        Everyone who can see this application sees these, except private notes.
      </p>
      <NoteForm
        key={added}
        application={application}
        afterAdding={added > 0}
        onSaved={() => setAdded(added + 1)}
      />
      {application.notes.length > 0 ? (
        <ul className="grid gap-3">
          {application.notes.map((note) =>
            editing === note.id ? (
              <li key={note.id}>
                <NoteForm
                  application={application}
                  note={note}
                  onSaved={() => {
                    edited.current = note.id
                    // Another note can be open by now.
                    setEditing((id) => (id === note.id ? undefined : id))
                  }}
                />
              </li>
            ) : (
              <NoteItem
                key={note.id}
                note={note}
                own={note.authorId === application.viewerId}
                edited={edited}
                onEdit={() => setEditing(note.id)}
              />
            ),
          )}
        </ul>
      ) : (
        <p className="text-muted-foreground">No notes yet.</p>
      )}
    </div>
  )
}

function NoteItem({
  note,
  own,
  edited,
  onEdit,
}: {
  note: Note
  own: boolean
  edited: RefObject<string | undefined>
  onEdit: () => void
}) {
  const run = useAction(jobsKey)
  const edit = useRef<HTMLButtonElement>(null)
  // On a wide screen the buttons stay beside the name, also when "Private"
  // leaves too little room for everything on one line.
  const beside = own && note.isPrivate
  useEffect(() => {
    if (edited.current !== note.id) return
    edited.current = undefined
    // Someone can be in another field by now. A click beside one focuses the tab
    // or the page around it.
    if (document.activeElement?.contains(edit.current)) edit.current?.focus()
  }, [edited, note.id])
  return (
    <li
      className={cn(
        'grid gap-1.5 rounded-2xl px-4 py-3',
        note.isPrivate ? 'bg-cream' : 'bg-tint',
      )}
    >
      <div
        className={cn(
          'flex flex-wrap items-center gap-x-2.5',
          beside && 'sm:flex-nowrap sm:items-start',
        )}
      >
        <div
          className={cn(
            'contents',
            beside &&
              'sm:flex sm:min-w-0 sm:flex-wrap sm:items-center sm:gap-x-2.5 sm:pt-0.5',
          )}
        >
          <Initials name={personName(note.author)} />
          <span className="min-w-0 font-semibold wrap-anywhere">
            {personName(note.author)}
          </span>
          <span className="text-sm text-muted-foreground">
            <LocalTime at={note.createdAt} />
          </span>
          {note.isPrivate && (
            <span className="flex items-center gap-1 text-sm font-semibold">
              <LockIcon className="size-4" />
              Private
            </span>
          )}
        </div>
        {own && (
          <span className="-my-1 ml-auto flex">
            <Button
              ref={edit}
              variant="ghost"
              size="sm"
              aria-label="Edit note"
              onClick={onEdit}
            >
              Edit
            </Button>
            <ConfirmButton
              label="Delete"
              ariaLabel="Delete note"
              title="Delete this note?"
              description="This cannot be undone."
              onConfirm={() =>
                run(
                  () => deleteNote({ data: { noteId: note.id } }),
                  'Note deleted',
                )
              }
            />
          </span>
        )}
      </div>
      <p className="wrap-anywhere whitespace-pre-line">{note.body}</p>
    </li>
  )
}

/** Adds a note, or edits the one it is given. */
function NoteForm({
  application: { id: applicationId, team },
  note,
  afterAdding = false,
  onSaved,
}: {
  application: ApplicationDetails
  note?: Note
  /** Whether it takes the place of the form of a note that was just added. */
  afterAdding?: boolean
  onSaved: () => void
}) {
  const queryClient = useQueryClient()
  const orRefused = useRefusalToast()
  const textarea = useRef<HTMLTextAreaElement>(null)
  const [isPrivate, setIsPrivate] = useState(note?.isPrivate ?? false)
  const editing = note !== undefined
  useEffect(() => {
    // Browsers put the cursor before the text.
    const field = textarea.current
    if (editing)
      field?.setSelectionRange(field.value.length, field.value.length)
  }, [editing])
  useEffect(() => {
    // As above, someone can be in another field by now.
    if (afterAdding && document.activeElement?.contains(textarea.current))
      textarea.current?.focus({ preventScroll: true })
  }, [afterAdding])
  function mention(name: string) {
    const field = textarea.current!
    const { selectionStart: start, selectionEnd: end, value } = field
    const space = start > 0 && !/\s/.test(value[start - 1]!) ? ' ' : ''
    field.setRangeText(`${space}@${name} `, start, end, 'end')
    setErrors({})
  }
  const { form, errors, setErrors, formError, pending } = useForm(
    noteSchema,
    async ({ body }) => {
      await orRefused(
        saveNote({
          data: { applicationId, noteId: note?.id, body, isPrivate },
        }),
      )
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.success('Note saved')
      onSaved()
    },
    (message) => sayNotSaved('The note was not saved.', message),
  )
  // Changed in another tab meanwhile. Saving would put the old text and setting
  // back. What someone changed here stays.
  const shown = useRef(note)
  useLayoutEffect(() => {
    const before = shown.current
    shown.current = note
    if (!note || !before) return
    const field = textarea.current
    if (field?.value === before.body) field.value = note.body
    setIsPrivate((now) => (now === before.isPrivate ? note.isPrivate : now))
  }, [note])
  return (
    <form
      {...form}
      className={cn(
        'grid gap-3 rounded-2xl border p-3',
        isPrivate && 'border-transparent bg-cream',
      )}
    >
      <TextareaField
        label={note ? 'Edit note' : 'Add a note'}
        name="body"
        ref={textarea}
        autoFocus={editing}
        defaultValue={note?.body}
        disabled={pending}
        className="transition disabled:delay-300"
        onChange={() => setErrors({})}
        hint={
          isPrivate
            ? 'Only you, the job lead, owners and admins see this. Nobody else gets an email when you mention them.'
            : !note
              ? 'Teammates you mention get an email.'
              : note.isPrivate &&
                'Everyone who can see this application will see this note. Teammates you mention get an email if they did not get one yet.'
        }
        error={errors.body}
        // Above the text, so that a longer hint does not move it.
        action={
          // The ring is inside, or the text field would cover a part of it.
          <label className="-mx-2 -my-1 flex min-h-11 cursor-pointer items-center gap-2 rounded-full px-2 text-[15px] font-semibold has-focus-visible:outline-3 has-focus-visible:-outline-offset-3 has-focus-visible:outline-ring">
            <LockIcon />
            Private note
            <Switch
              checked={isPrivate}
              // What the page compares it with before someone leaves.
              defaultChecked={note?.isPrivate}
              onCheckedChange={(checked) => {
                setIsPrivate(checked)
                setErrors({})
              }}
              disabled={pending}
              className="focus-visible:border-transparent focus-visible:ring-0 disabled:delay-300"
            />
          </label>
        }
      />
      <FormError>{formError}</FormError>
      <div className="flex flex-wrap gap-2">
        <SubmitButton pending={pending} size="sm">
          {note ? 'Save' : 'Add note'}
        </SubmitButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={pending}>
            <Button type="button" variant="outline" size="sm">
              Mention
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="max-w-(--radix-dropdown-menu-content-available-width)"
            // Back to the text, not to the button.
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              textarea.current?.focus()
            }}
          >
            {keysOf(mentionGroups).map((group) => (
              <DropdownMenuItem
                key={group}
                className="flex-col items-start gap-0 py-2"
                onSelect={() => mention(group)}
              >
                @{group}
                <span className="text-sm font-normal text-muted-foreground">
                  {mentionGroups[group]}
                </span>
              </DropdownMenuItem>
            ))}
            {team.map((person) => (
              <DropdownMenuItem
                key={person.id}
                className="wrap-anywhere"
                onSelect={() => mention(person.name)}
              >
                {person.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {note && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={onSaved}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  )
}

const ratingOptions = ([1, 2, 3, 4] as const).map((value) => ({
  value,
  label: ratings[value],
}))

export function Evaluations({
  application: { id, evaluations, viewerId },
}: {
  application: ApplicationDetails
}) {
  const queryClient = useQueryClient()
  const orRefused = useRefusalToast()
  const own = evaluations.find((row) => row.authorId === viewerId)
  const { form, errors, formError, pending } = useForm(
    evaluationSchema,
    async (input) => {
      await orRefused(saveEvaluation({ data: { applicationId: id, ...input } }))
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.success('Evaluation saved')
    },
  )
  const summary = ratingOptions
    .map(({ value, label }) => ({
      label,
      count: evaluations.filter((row) => row.rating === value).length,
    }))
    .filter(({ count }) => count > 0)
    .map(({ label, count }) => `${count} × ${label}`)

  return (
    <Section title="Evaluations">
      {evaluations.length > 0 && (
        <>
          <p className="font-semibold">{summary.join(', ')}</p>
          <ul className="grid gap-4">
            {evaluations.map((row) => (
              <li key={row.id} className="flex gap-3">
                <Initials name={personName(row.author)} />
                <div className="grid min-w-0 gap-0.5">
                  <p className="wrap-anywhere">
                    <span className="font-semibold">
                      {personName(row.author)}
                    </span>
                    : {ratings[row.rating as Rating]}
                  </p>
                  {row.comment && (
                    <p className="wrap-anywhere whitespace-pre-line text-muted-foreground">
                      {row.comment}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      <form
        {...form}
        className={cn(
          'grid gap-4',
          evaluations.length > 0 && 'border-t border-border pt-5',
        )}
      >
        <fieldset
          aria-describedby={errors.rating ? 'rating-message' : undefined}
        >
          <legend className="mb-2 font-semibold">Your rating</legend>
          <div className="grid grid-cols-2 gap-2">
            {ratingOptions.map(({ value, label }) => (
              <label
                key={value}
                className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-full border border-input px-4 font-semibold has-checked:border-primary has-checked:bg-tint-strong has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"
              >
                <input
                  type="radio"
                  name="rating"
                  value={value}
                  defaultChecked={own?.rating === value}
                  className="size-4 accent-primary"
                />
                {label}
              </label>
            ))}
          </div>
          {errors.rating && (
            <p
              id="rating-message"
              className="mt-2 text-[15px] font-semibold text-destructive"
            >
              {errors.rating}
            </p>
          )}
        </fieldset>
        <TextareaField
          label="Comment (optional)"
          name="comment"
          defaultValue={own?.comment}
          error={errors.comment}
        />
        <FormError>{formError}</FormError>
        <SubmitButton
          pending={pending}
          size="sm"
          className="justify-self-start"
        >
          {own ? 'Update evaluation' : 'Save evaluation'}
        </SubmitButton>
      </form>
    </Section>
  )
}
