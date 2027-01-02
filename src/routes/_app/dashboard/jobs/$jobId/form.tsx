import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ConfirmButton, useAction } from '#/components/actions.tsx'
import { Field, NativeSelectField, TextareaField } from '#/components/form.tsx'
import { LockIcon, PlusIcon } from '#/components/icons.tsx'
import { Section } from '#/components/page.tsx'
import { Segmented } from '#/components/segmented.tsx'
import {
  ListNote,
  MoveButtons,
  keepNoteRoom,
  moved,
  movedButton,
  rowOf,
  stillAtUndo,
  useListChanges,
  useListFocus,
} from '#/components/sortable-row.tsx'
import { useOnTrial } from '#/components/trial.ts'
import { Button } from '#/components/ui/button.tsx'
import { templatesQuery } from '#/lib/functions/emails.ts'
import {
  deleteQuestion,
  jobQuery,
  jobsKey,
  reorder,
  saveQuestion,
  updateFormSettings,
} from '#/lib/functions/jobs.ts'
import {
  formFields,
  keysOf,
  questionSchema,
  questionTypes,
} from '#/lib/jobs.ts'
import type { FormField, QuestionInput } from '#/lib/jobs.ts'
import { whyNotLoaded } from '#/lib/page-organization.ts'

export const Route = createFileRoute('/_app/dashboard/jobs/$jobId/form')({
  component: ApplicationForm,
})

type Question = QuestionInput & { id: string }
type Setting = 'required' | 'optional' | 'hidden'

const settings = [
  { value: 'required', label: 'Required' },
  { value: 'optional', label: 'Optional' },
  { value: 'hidden', label: 'Off' },
] as const
const needs = [
  { value: 'required', label: 'Required' },
  { value: 'optional', label: 'Optional' },
] as const

const shorter =
  ' Shorter forms get more applicants, so make some of these optional.'

/** Names a field of a job, for what is chosen and saved. */
const keyOf = (jobId: string, field: FormField) => `${jobId} ${field}`

function ApplicationForm() {
  const { jobId } = Route.useParams()
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  // A setting shows at once, before the server has it.
  const [chosen, setChosen] = useState<Partial<Record<string, Setting>>>({})
  const setting = (field: FormField) =>
    chosen[keyOf(jobId, field)] ?? job.formFields[field]

  const count = (value: 'required' | 'optional') =>
    keysOf(formFields).filter((field) => setting(field) === value).length +
    job.questions.filter((q) => q.required === (value === 'required')).length
  const must = count('required') + 2
  const may = count('optional')

  return (
    <div className="flex flex-col gap-7">
      <div className="grid text-[17px] font-semibold *:col-start-1 *:row-start-1">
        <p aria-live="polite">
          Applicants must fill in {must} things
          {may ? ` and can skip ${may}.` : '.'}
          {must > 8 && shorter}
        </p>
        {/* As long as it can be, so that nothing below moves while someone chooses. */}
        <p aria-hidden className="invisible">
          Applicants must fill in 00 things and can skip 00.{shorter}
        </p>
      </div>
      {/* Each in its own box, as the redesign draws no line between them. */}
      <div>
        <StandardFields setting={setting} onChoose={setChosen} />
      </div>
      <div>
        <Questions />
      </div>
      <div>
        <ConfirmationEmail key={jobId} />
      </div>
    </div>
  )
}

function StandardFields({
  setting,
  onChoose,
}: {
  setting: (field: FormField) => Setting
  onChoose: React.Dispatch<
    React.SetStateAction<Partial<Record<string, Setting>>>
  >
}) {
  const { jobId } = Route.useParams()
  const queryClient = useQueryClient()
  const run = useAction(jobsKey)

  async function choose(field: FormField, next: Setting) {
    const key = keyOf(jobId, field)
    onChoose((all) => ({ ...all, [key]: next }))
    const isNewest = () => saving.get(key) === save
    const save: Promise<unknown> = Promise.allSettled([saving.get(key)]).then(
      async () => {
        // One that was replaced while it waited is not sent.
        if (!isNewest()) return
        await updateFormSettings({
          data: { jobId, settings: { formFields: { [field]: next } } },
        })
        // Now, because loading the job again can fail.
        queryClient.setQueryData(
          jobQuery(jobId).queryKey,
          (job) =>
            job && { ...job, formFields: { ...job.formFields, [field]: next } },
        )
      },
    )
    saving.set(key, save)
    await run(
      () => save,
      // The field already shows a newer choice, which reports itself.
      () =>
        isNewest()
          ? `${formFields[field]} is now ${next === 'hidden' ? 'off' : next}`
          : undefined,
    )
    if (isNewest()) onChoose((all) => ({ ...all, [key]: undefined }))
  }

  return (
    <Section
      title="Standard fields"
      description="Choose what people must fill in, what they can skip and what to leave out."
    >
      <div className="border-t-[1.5px] border-foreground">
        <div className="flex min-h-[68px] flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border">
          <span className="text-[17px] font-semibold">Name and email</span>
          <span className="flex items-center gap-2 pr-1 text-muted-foreground">
            <LockIcon />
            Always required
          </span>
        </div>
        {keysOf(formFields).map((field) => {
          const value = setting(field)
          return (
            <div
              key={field}
              className="flex min-h-[68px] flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border py-1"
            >
              <span
                className={`text-[17px] font-semibold ${value === 'hidden' ? 'text-muted-foreground' : ''}`}
              >
                {formFields[field]}
              </span>
              <Segmented
                label={formFields[field]}
                size="sm"
                options={settings}
                value={value}
                onChange={(next) => choose(field, next)}
              />
            </div>
          )
        })}
      </div>
    </Section>
  )
}

/** The last save of each job's confirmation email, and of each standard field by
 * `keyOf`. It goes on when its page is left, and the next one waits for it, so that
 * the last choice is what stays. */
const saving = new Map<string, Promise<unknown>>()

/** The jobs with a choice that has waited so long that the page says so, until
 * none of their choices waits. */
const late = new Set<string>()
const lateListeners = new Set<() => void>()
function setLate(jobId: string, isLate: boolean) {
  if (isLate) late.add(jobId)
  else late.delete(jobId)
  for (const listener of lateListeners) listener()
}
const useIsLate = (jobId: string) =>
  useSyncExternalStore(
    (listener) => {
      lateListeners.add(listener)
      return () => lateListeners.delete(listener)
    },
    () => late.has(jobId),
    () => false,
  )

function ConfirmationEmail() {
  const { jobId } = Route.useParams()
  const { data: job } = useSuspenseQuery(jobQuery(jobId))
  const { data, error } = useQuery(templatesQuery)
  const onTrial = useOnTrial()
  const queryClient = useQueryClient()
  const run = useAction(jobsKey)
  // Shows at once, before the server has it.
  const [chosen, setChosen] = useState<string>()
  const isLate = useIsLate(jobId)
  const lastTyped = useRef(-Infinity)
  const value = chosen ?? job.confirmationTemplateId ?? ''
  const templates = data?.templates.filter(
    ({ kind, subject, body }) => kind === 'custom' && subject && body,
  )
  const ready =
    templates && (!value || templates.some(({ id }) => id === value))
  // The list is from before a teammate added the job's template, or the job from
  // before they chose another one and deleted this.
  const outdated = templates && !ready
  useEffect(() => {
    if (!outdated) return
    for (const { queryKey } of [templatesQuery, jobQuery(jobId)])
      void queryClient.invalidateQueries({ queryKey, exact: true })
  }, [outdated, value, jobId, queryClient])

  /** The browser takes letters less than a second apart as one word. If the
   * field goes back before its end, the next letter chooses the same again. */
  async function wordTyped() {
    for (;;) {
      const left = lastTyped.current + 1050 - performance.now()
      if (left <= 0) return
      await new Promise((resolve) => setTimeout(resolve, left))
    }
  }

  async function choose(id: string) {
    setChosen(id)
    const isNewest = () => saving.get(jobId) === save
    const timer = setTimeout(() => setLate(jobId, true), 10_000)
    const save: Promise<boolean> = Promise.resolve(saving.get(jobId)).then(() =>
      run(
        () =>
          updateFormSettings({
            data: { jobId, settings: { confirmationTemplateId: id || null } },
          }).finally(() => {
            clearTimeout(timer)
            // The newest is sent last.
            if (isNewest()) setLate(jobId, false)
          }),
        // The field already shows a newer choice, which reports itself.
        () => (isNewest() ? 'Confirmation email saved' : undefined),
      ),
    )
    saving.set(jobId, save)
    const saved = await save
    await wordTyped()
    if (isNewest()) setChosen(undefined)
    // Perhaps it can no longer be used, and leaves the list.
    if (!saved)
      void queryClient.invalidateQueries({ queryKey: templatesQuery.queryKey })
  }

  return (
    <Section
      title="Confirmation email"
      description={
        onTrial
          ? 'Not sent during your trial. Once you have paid for a plan, everyone who applies for this job gets it.'
          : 'Sent to everyone who applies for this job.'
      }
    >
      <NativeSelectField
        label="Template"
        name="confirmationTemplateId"
        hint="Owners and admins write the templates in Settings."
        error={
          ready
            ? undefined
            : whyNotLoaded(
                error,
                'The templates could not be loaded. Reload the page to try again.',
              )
        }
        // Not while a newer list loads, which would lose the focus.
        disabled={!templates}
        value={value}
        onKeyDown={(event) => {
          if (event.key.length === 1) lastTyped.current = event.timeStamp
        }}
        onChange={(event) => choose(event.target.value)}
      >
        {!ready && (
          <option value={value}>
            {error ? 'Not loaded' : 'Loading the templates…'}
          </option>
        )}
        {templates && (
          <>
            <option value="">Application received</option>
            {templates.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </>
        )}
      </NativeSelectField>
      {/* Always there, or screen readers do not announce the text. */}
      <p
        role="status"
        className="text-[15px] leading-[1.45] wrap-anywhere empty:absolute"
      >
        {isLate &&
          'Your choice is not saved yet. HirePug has not answered. Reload the page, then check the template.'}
      </p>
    </Section>
  )
}

type Draft = Omit<QuestionInput, 'options'> & { options: string }
const toDraft = (question: QuestionInput): Draft => ({
  ...question,
  options: question.options.join('\n'),
})
const blank: Draft = {
  label: '',
  type: 'short_text',
  options: '',
  required: false,
}

function Questions() {
  const { jobId } = Route.useParams()
  const {
    data: { questions },
  } = useSuspenseQuery(jobQuery(jobId))
  const changes = useListChanges(jobsKey)
  // The question being edited, or "new" while adding one.
  const [editing, setEditing] = useState<string>()
  const [draft, setDraft] = useState(blank)
  const { root, focusOn } = useListFocus(changes.busy, '[data-add]')
  // The question that the note is about.
  const changed = useRef('')

  // In sight on a long list, and never over the buttons of the editor.
  const floating = changes.note && !editing

  const start = (id?: string, from = blank) => {
    setEditing(id)
    setDraft(from)
    changes.say()
  }
  const ids = questions.map((question) => question.id)
  const move = (index: number, by: 1 | -1) => async () => {
    const { id, label } = questions[index]!
    // Short, or the note would cover much of a phone.
    const short = [...label].slice(0, 40).join('')
    const name = short === label ? label : `${short.trimEnd()}…`
    changed.current = id
    await changes.run(
      () =>
        reorder({
          data: { jobId, list: 'questions', ids: moved(ids, index, by) },
        }),
      `“${name}” moved ${by < 0 ? 'up' : 'down'}.`,
      () => reorder({ data: { jobId, list: 'questions', ids } }),
    )
    // Unless the person went on to something else.
    if (document.activeElement?.matches('body, :disabled')) {
      void focusOn(...movedButton(id, by))
    }
  }

  async function undo() {
    const id = changed.current
    if ((await changes.undo()) && stillAtUndo()) {
      void focusOn(`${rowOf(id)} [data-edit]`)
    }
  }

  async function save(question?: Question) {
    if (!draft.label.trim()) return changes.say('Write the question first.')
    const parsed = questionSchema.safeParse(draft)
    if (!parsed.success) {
      return changes.say(parsed.error.issues[0]?.message)
    }
    const send = (questionId: string | undefined, input: QuestionInput) =>
      saveQuestion({ data: { jobId, questionId, question: input } })
    let id = ''
    const done = question
      ? await changes.run(
          () => send(question.id, parsed.data),
          'Question saved.',
          () => send(question.id, question),
        )
      : await changes.run(
          async () => {
            id = await send(undefined, parsed.data)
          },
          'Question added.',
          () => deleteQuestion({ data: { jobId, questionId: id } }),
        )
    if (!done) return
    changed.current = question?.id ?? id
    setEditing(undefined)
  }

  const editor = (question?: Question) => (
    <QuestionEditor
      draft={draft}
      isChanged={keysOf(blank).some(
        (key) => draft[key] !== (question ? toDraft(question) : blank)[key],
      )}
      onDraft={(change) => setDraft({ ...draft, ...change })}
      saveLabel={question ? 'Save question' : 'Add question'}
      busy={changes.busy}
      onSave={() => save(question)}
      onCancel={() => start()}
    />
  )

  return (
    <Section
      title="Your questions"
      description="Shown after the standard fields, in this order. Changes are saved as you make them."
    >
      <div ref={root} className="flex flex-col">
        <ol className="border-t-[1.5px] border-foreground">
          {questions.map((question, index) => (
            <li
              key={question.id}
              data-item={question.id}
              className="border-b border-border"
            >
              {editing === question.id ? (
                <div className="py-3">{editor(question)}</div>
              ) : (
                <div className="flex min-h-[72px] flex-wrap items-center gap-x-3 gap-y-1">
                  <div data-move>
                    <MoveButtons
                      upLabel={`Move up: ${question.label}`}
                      downLabel={`Move down: ${question.label}`}
                      onUp={
                        index > 0 && !changes.busy ? move(index, -1) : undefined
                      }
                      onDown={
                        index < questions.length - 1 && !changes.busy
                          ? move(index, 1)
                          : undefined
                      }
                    />
                  </div>
                  <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-0.5 sm:flex-[1_1_260px]">
                    <span className="text-[17px] font-semibold [overflow-wrap:anywhere]">
                      {question.label}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      {questionTypes[question.type]}
                    </span>
                  </div>
                  <span
                    className={`sm:flex-[0_0_90px] ${question.required ? 'font-semibold' : 'text-muted-foreground'}`}
                  >
                    {question.required ? 'Required' : 'Optional'}
                  </span>
                  <div className="flex gap-2">
                    <Button
                      data-edit
                      variant="ghost"
                      size="sm"
                      className="px-3.5 text-link"
                      aria-label={`Edit: ${question.label}`}
                      onClick={() => start(question.id, toDraft(question))}
                    >
                      Edit
                    </Button>
                    <ConfirmButton
                      label="Delete"
                      ariaLabel={`Delete: ${question.label}`}
                      title="Delete this question?"
                      description={`“${question.label}” is removed from the form, together with the answers that candidates already gave.`}
                      onConfirm={() =>
                        changes.run(
                          () =>
                            deleteQuestion({
                              data: { jobId, questionId: question.id },
                            }),
                          'Question deleted.',
                        )
                      }
                    />
                  </div>
                </div>
              )}
            </li>
          ))}
        </ol>
        {questions.length === 0 && editing !== 'new' && (
          <p className="py-5 text-muted-foreground">
            No questions yet. Applicants only fill in the standard fields.
          </p>
        )}
        {editing === 'new' && <div className="pt-4">{editor()}</div>}
        {editing !== 'new' && (
          <Button
            data-add
            variant="secondary"
            size="sm"
            className="mt-4 self-start"
            onClick={() => start('new')}
          >
            <PlusIcon />
            Add question
          </Button>
        )}
        <div
          ref={keepNoteRoom}
          data-table-note={floating ? '' : undefined}
          className={`mt-4 flex flex-col self-start ${floating ? 'sticky bottom-4 z-10' : ''}`}
        >
          <ListNote
            note={changes.note}
            canUndo={!editing}
            onUndo={undo}
            quietUndo
            className={floating ? 'shadow-md' : ''}
          />
        </div>
      </div>
    </Section>
  )
}

function QuestionEditor({
  draft,
  isChanged,
  onDraft,
  saveLabel,
  busy,
  onSave,
  onCancel,
}: {
  draft: Draft
  isChanged: boolean
  onDraft: (change: Partial<Draft>) => void
  saveLabel: string
  busy: boolean
  onSave: () => void
  onCancel: () => void
}) {
  return (
    <div
      data-unsaved={isChanged ? '' : undefined}
      className="flex flex-col gap-4 rounded-[14px] bg-tint p-[18px]"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onCancel()
        // Enter in the options box starts a new line instead.
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          onSave()
        }
      }}
    >
      <Field
        label="Question"
        name="label"
        autoFocus
        autoComplete="off"
        placeholder="For example, Which design tools do you use?"
        value={draft.label}
        onChange={(event) => onDraft({ label: event.target.value })}
      />
      <div className="flex flex-wrap gap-x-6 gap-y-4">
        <div className="flex-[1_1_200px]">
          <NativeSelectField
            label="Answer type"
            name="type"
            value={draft.type}
            onChange={(event) =>
              onDraft({ type: event.target.value as Draft['type'] })
            }
          >
            {keysOf(questionTypes).map((type) => (
              <option key={type} value={type}>
                {questionTypes[type]}
              </option>
            ))}
          </NativeSelectField>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-[15px] leading-tight font-semibold">
            Is an answer needed?
          </span>
          <Segmented
            label="Is an answer needed?"
            size="sm"
            options={needs}
            value={draft.required ? 'required' : 'optional'}
            onChange={(value) => onDraft({ required: value === 'required' })}
          />
        </div>
      </div>
      {draft.type === 'single_select' && (
        <TextareaField
          label="Options"
          name="options"
          rows={5}
          hint="One per line."
          value={draft.options}
          onChange={(event) => onDraft({ options: event.target.value })}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={onSave}>
          {saveLabel}
        </Button>
        <Button variant="ghost" size="sm" className="px-3.5" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}
