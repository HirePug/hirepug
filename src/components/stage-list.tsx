import { useRouter } from '@tanstack/react-router'
import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { sayNotSaved } from '#/components/actions.tsx'
import {
  confirmLeaving,
  hasUnsavedText,
  useFormSave,
  useUnsavedQuestion,
} from '#/components/candidate-stepper.tsx'
import { nativeSelectClass, useIsOpen } from '#/components/form.tsx'
import { PlusIcon } from '#/components/icons.tsx'
import { Section } from '#/components/page.tsx'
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
  useListFocus,
  useRowDrag,
} from '#/components/sortable-row.tsx'
import type { useListChanges } from '#/components/sortable-row.tsx'
import { StageDot } from '#/components/stage-dot.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { stageNameSchema } from '#/lib/jobs.ts'
import type { StageKind } from '#/lib/jobs.ts'

const IDEAS = ['Phone call', 'Test task', 'Team interview', 'Reference check']

type Stage = {
  id: string
  name: string
  kind: StageKind
  /** Leave out for stages that nobody can be in. */
  applicants?: number | null
  /** What to say of its scorecard, below the name. */
  scorecard?: string
  /** The name of its event template. */
  eventTemplate?: string
  /** The same of its automatic email. */
  automaticEmail?: ReactNode
}

/** A change to save, and how to take it back when that is possible. */
type Change = { save: () => Promise<unknown>; undo?: () => Promise<unknown> }

/** What a form below a stage gets, such as that for its scorecard. */
export type ScorecardPanel = {
  /** While something is saved. */
  busy: boolean
  /** Closes the form, unless it throws what went wrong. */
  onSave: (
    change: Change,
    isRemoved: boolean,
    isPaused?: boolean,
  ) => Promise<void>
  onCancel: () => void
}

/** The forms that can open below a stage. */
const panels = {
  scorecard: 'Scorecard',
  event: 'Event template',
  email: 'Automatic email',
}
type Panel = keyof typeof panels

/** Narrow, so that the five buttons of a stage are on one line on a desktop. */
const rowButton = 'px-2.5 text-[15px]'

const people = (count: number) =>
  `${count} ${count === 1 ? 'applicant' : 'applicants'}`

/** What is being done to the list right now. */
type Mode = { kind: 'add' } | { kind: 'rename' | 'delete'; id: string }

/** The stages of a job, or the default stages of an organization. */
export function StageList({
  title,
  description,
  stages: saved,
  highlight,
  moreIdeas = [],
  changes,
  onAdd,
  onRename,
  onReorder,
  onDelete,
  scorecardPanel,
  eventPanel,
  emailPanel,
}: {
  title: string
  description: string
  stages: Stage[]
  /** The id of the stage to show first, if it still exists. */
  highlight?: string
  moreIdeas?: string[]
  changes: ReturnType<typeof useListChanges>
  onAdd: (name: string) => Change
  onRename: (stage: Stage, name: string) => Change
  onReorder: (ids: string[]) => Change
  onDelete: (stage: Stage, moveTo?: string) => Change
  scorecardPanel: (stageId: string, panel: ScorecardPanel) => ReactNode
  eventPanel: (stageId: string, panel: ScorecardPanel) => ReactNode
  /** Leave out for stages that send nothing. */
  emailPanel?: (stageId: string, panel: ScorecardPanel) => ReactNode
}) {
  const router = useRouter()
  const { root, focusOn } = useListFocus(changes.busy, '[data-add]')
  const [highlighted, setHighlighted] = useState(highlight)
  useLayoutEffect(() => {
    if (!highlight) return
    const show = () => {
      const found = root.current?.querySelector(rowOf(highlight))
      found?.scrollIntoView({ block: 'center' })
      found
        ?.querySelector<HTMLElement>('[data-rename]')
        ?.focus({ preventScroll: true })
    }
    show()
    // Again after the router has scrolled a new page to the top.
    const stop = router.subscribe('onRendered', () => {
      stop()
      show()
    })
    return stop
  }, [highlight, root, router])

  // The first and the last stage stay in place.
  const ids = saved.slice(1, -1).map((stage) => stage.id)
  const drag = useRowDrag(ids, saveOrder)
  const stages = [
    saved[0]!,
    ...drag.order.flatMap((id) => saved.find((stage) => stage.id === id) ?? []),
    saved.at(-1)!,
  ]
  // The note is in sight on a long list, and never on top of what gets the
  // focus. During a drag it would hide rows and make the page scroll too early.
  const floating = changes.note && !drag.dragging
  // The stage that was moved, or whose scorecard, event template or automatic email was saved,
  // while that can be undone. It gets the focus after Undo.
  const movedStage = useRef<string>(undefined)

  const [chosen, setMode] = useState<Mode>()
  // Someone else may have deleted the stage meanwhile.
  const mode =
    chosen?.kind === 'add' || stages.some((stage) => stage.id === chosen?.id)
      ? chosen
      : undefined
  const [draft, setDraft] = useState('')
  /** Whose name is being saved. */
  const [saving, setSaving] = useState<Mode>()
  const [target, setTarget] = useState('')
  const last = stages.length - 1
  /** The forms that are open below stages. Apart from `mode`, so that what is
   * typed there stays while the list changes. */
  const [open, setOpen] = useState<{ id: string; panel: Panel }[]>([])
  // One that is gone would open again by itself with a new stage of that id, which
  // is the name in the default stages.
  const exists = ({ id }: { id: string }) =>
    saved.some((stage) => stage.id === id)
  if (!open.every(exists)) setOpen(open.filter(exists))
  const isOpenPage = useIsOpen()
  const saveForm = useFormSave()
  useUnsavedQuestion()
  /** Asks before the forms below a stage go away with something not saved. Undo
   * needs no question: opening a form takes its note away. */
  const keepsForms = (id: string) =>
    hasUnsavedText(`main ${rowOf(id)} [data-panel] form`) && !confirmLeaving()

  const start = (next: Mode | undefined, text = '') => {
    setMode(next)
    setDraft(text)
    setHighlighted(undefined)
    changes.say()
  }
  const cancel = () => start(undefined)
  /** After saving, unless something else was started meanwhile. */
  const close = () => setMode((now) => (now === chosen ? undefined : now))
  /** The name typed, or nothing after saying what is wrong with it. */
  const checkName = (id?: string) => {
    const name = draft.trim()
    if (!name) return void changes.say('Give the stage a name.')
    if (
      stages.some(
        (stage) =>
          stage.id !== id && stage.name.toLowerCase() === name.toLowerCase(),
      )
    ) {
      return void changes.say(`There is already a stage called ${name}.`)
    }
    const { error } = stageNameSchema.safeParse({ name })
    if (error) return void changes.say(error.issues[0]!.message)
    return name
  }
  const keys = (save: () => void) => (event: React.KeyboardEvent) => {
    if (event.key === 'Enter' && !changes.busy) save()
    if (event.key === 'Escape') cancel()
  }

  const run = ({ save, undo }: Change, text: string, movedId?: string) => {
    movedStage.current = movedId
    setHighlighted(undefined)
    return changes.run(save, text, undo)
  }

  /** Saves the name that was typed, also when the page is left meanwhile. */
  async function saveName(name: string, { save, undo }: Change, text: string) {
    const list = root.current
    movedStage.current = undefined
    setHighlighted(undefined)
    setSaving(chosen)
    const done = await changes.run(
      () => saveForm(save),
      text,
      undo,
      (message) =>
        isOpenPage(list)
          ? changes.say(message)
          : sayNotSaved(`${name} was not saved.`, message),
    )
    setSaving(undefined)
    if (done) close()
  }
  /** Around the field for a name. The page asks before it drops that, see
   * `useUnsavedQuestion`. */
  const nameForm = {
    'data-form': '',
    'data-saving': saving && saving === chosen ? '' : undefined,
  }

  const isOpenBelow = ({ id }: Stage, panel: Panel) =>
    open.some((other) => other.id === id && other.panel === panel)
  const formOf = ({ id }: Stage, panel: Panel) =>
    `${rowOf(id)} [data-panel=${panel}] form`

  const panelOf = (stage: Stage, panel: Panel): ScorecardPanel => {
    const { id, name } = stage
    const onCancel = () => {
      setOpen((now) =>
        now.filter((other) => other.id !== id || other.panel !== panel),
      )
      void focusOn(`${rowOf(id)} [data-opens=${panel}]`)
    }
    return {
      busy: changes.busy,
      onCancel,
      onSave: async ({ save, undo }, isRemoved, isPaused) => {
        const list = root.current
        let refused = ''
        movedStage.current = id
        const done = await changes.run(
          () => saveForm(save),
          `${panels[panel]} of ${name} ${isRemoved ? 'removed' : isPaused ? 'paused' : 'saved'}.`,
          undo,
          (message) => (refused = message),
        )
        await dataShown()
        const isOpen = list?.querySelector(formOf(stage, panel))
        if (done) {
          if (isOpen) onCancel()
          return
        }
        if (!isOpenPage(list)) {
          sayNotSaved(
            `The ${panels[panel].toLowerCase()} of ${name} was not saved.`,
            refused,
          )
        }
        // Closed meanwhile, or someone else deleted the stage.
        else if (!isOpen) changes.say(refused)
        throw new Error(refused)
      },
    }
  }

  const panelButton = (stage: Stage, panel: Panel) => (
    <Button
      data-opens={panel}
      variant="ghost"
      size="sm"
      className={`${rowButton} text-link`}
      aria-label={`${panels[panel]} of ${stage.name}`}
      aria-expanded={isOpenBelow(stage, panel)}
      // A form opened during a save would start with the old values.
      disabled={changes.busy}
      onClick={() => {
        if (isOpenBelow(stage, panel)) {
          return void focusOn(`${formOf(stage, panel)} :is(input, select)`)
        }
        changes.say()
        setOpen([...open, { id: stage.id, panel }])
      }}
    >
      {panels[panel]}
    </Button>
  )
  const panelBox = (
    stage: Stage,
    panel: Panel,
    content: typeof scorecardPanel | undefined,
  ) =>
    content &&
    isOpenBelow(stage, panel) && (
      <div
        data-panel={panel}
        // Narrow on a phone, so that all of a choice in a menu shows.
        className="mb-3.5 rounded-[14px] bg-tint px-3 py-4 sm:ml-[148px] sm:px-[18px]"
      >
        {content(stage.id, panelOf(stage, panel))}
      </div>
    )

  function saveOrder(next: string[], id: string) {
    const { name } = saved.find((stage) => stage.id === id)!
    const up = next.indexOf(id) < ids.indexOf(id)
    return run(
      onReorder([saved[0]!.id, ...next, saved.at(-1)!.id]),
      `${name} moved ${up ? 'up' : 'down'}.`,
      id,
    )
  }
  const move = (id: string, by: 1 | -1) => async () => {
    await saveOrder(moved(ids, ids.indexOf(id), by), id)
    // Unless the person went on to something else, such as typing a name.
    if (document.activeElement?.matches('body, :disabled')) {
      void focusOn(...movedButton(id, by))
    }
  }

  async function add() {
    const name = checkName()
    if (!name) return
    await saveName(name, onAdd(name), `${name} added.`)
  }

  const adding = mode?.kind === 'add'
  const addRow = (
    <div className="border-b border-border py-3 sm:pl-[148px]">
      {adding ? (
        <>
          <div {...nameForm} className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="Name of the new stage"
              placeholder="For example, Portfolio review"
              autoFocus
              value={draft}
              data-unsaved={draft.trim() ? '' : undefined}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={keys(add)}
              className="max-w-80 flex-[1_1_220px]"
            />
            <Button size="sm" disabled={changes.busy} onClick={add}>
              Add stage
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="px-3.5"
              onClick={cancel}
            >
              Cancel
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-2.5">
            <span className="text-sm text-muted-foreground">Ideas</span>
            {[...moreIdeas, ...IDEAS]
              .filter(
                (idea) =>
                  !stages.some(
                    (stage) => stage.name.toLowerCase() === idea.toLowerCase(),
                  ),
              )
              .map((idea) => (
                <Button
                  key={idea}
                  variant="secondary"
                  size="sm"
                  className="px-3.5 text-[15px]"
                  onClick={() => setDraft(idea)}
                >
                  {idea}
                </Button>
              ))}
          </div>
        </>
      ) : (
        <Button
          data-add
          variant="secondary"
          size="sm"
          onClick={() => start({ kind: 'add' })}
        >
          <PlusIcon />
          Add stage
        </Button>
      )}
    </div>
  )

  return (
    // A wrapper, so the section counts as the first and has no line above.
    <div ref={root}>
      <Section title={title} description={description}>
        <div data-message-room className="flex flex-col">
          <ol className="border-t-[1.5px] border-foreground">
            {stages.map((stage, index) => {
              const applicants = stage.applicants ?? 0
              const fixed = index === 0 || index === last
              const mine = mode && 'id' in mode && mode.id === stage.id
              const renaming = mine && mode.kind === 'rename'
              const removing = mine && mode.kind === 'delete'
              const others = stages.filter(
                (other, at) => other.id !== stage.id && at !== last,
              )

              async function rename() {
                const name = checkName(stage.id)
                if (!name) return
                if (name === stage.name) return cancel()
                // A default stage is known by its name, so its forms would close.
                if (stage.id === stage.name && keepsForms(stage.id)) return
                await saveName(
                  name,
                  onRename(stage, name),
                  `${stage.name} is now called ${name}.`,
                )
              }
              async function remove(moveTo?: string) {
                const to = stages.find((other) => other.id === moveTo)
                const done = await run(
                  onDelete(stage, moveTo),
                  to
                    ? `${stage.name} deleted. ${people(applicants)} moved to ${to.name}.`
                    : `${stage.name} deleted.`,
                )
                if (done) close()
              }

              const { className, ...rest } = drag.row(stage.id)
              // Nobody is moved to the first one.
              const hasEmail = Boolean(emailPanel) && index > 0
              return (
                <li
                  key={stage.id}
                  data-item={stage.id}
                  className={`border-b border-border ${className}`}
                  {...rest}
                >
                  {index === last && addRow}
                  <div
                    className={`flex min-h-[68px] flex-wrap items-center gap-x-3 gap-y-1 py-1.5 ${highlighted === stage.id ? 'bg-cream' : ''}`}
                  >
                    {/* As wide without a handle, so the names line up. */}
                    <div data-move className="flex w-[136px] justify-end">
                      {!fixed && (
                        <DragHandle
                          disabled={changes.busy || ids.length < 2}
                          {...drag.handle(stage.id)}
                        />
                      )}
                      <MoveButtons
                        locked={fixed}
                        upLabel={`Move ${stage.name} up`}
                        downLabel={`Move ${stage.name} down`}
                        onUp={
                          index > 1 && !changes.busy
                            ? move(stage.id, -1)
                            : undefined
                        }
                        onDown={
                          index < last - 1 && !changes.busy
                            ? move(stage.id, 1)
                            : undefined
                        }
                      />
                    </div>
                    {renaming ? (
                      <div
                        {...nameForm}
                        className="flex flex-[1_1_300px] flex-wrap items-center gap-2 py-2"
                      >
                        <Input
                          aria-label="Stage name"
                          autoFocus
                          value={draft}
                          data-unsaved={
                            draft.trim() === stage.name ? undefined : ''
                          }
                          onChange={(event) => setDraft(event.target.value)}
                          onKeyDown={keys(rename)}
                          className="max-w-80 flex-[1_1_220px]"
                        />
                        <Button
                          size="sm"
                          disabled={changes.busy}
                          onClick={rename}
                        >
                          Save name
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="px-3.5"
                          onClick={cancel}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <>
                        <div className="flex min-w-0 flex-[1_1_120px] items-center gap-3">
                          <StageDot kind={stage.kind} position={index} />
                          <div className="flex min-w-0 flex-col gap-px">
                            <span className="text-[17px] font-semibold [overflow-wrap:anywhere]">
                              {stage.name}
                            </span>
                            {fixed && (
                              <span className="text-sm text-muted-foreground">
                                {index === 0
                                  ? 'Everyone starts here'
                                  : 'Always the last stage'}
                              </span>
                            )}
                            {stage.scorecard && (
                              <span className="text-sm [overflow-wrap:anywhere] text-muted-foreground">
                                Scorecard: {stage.scorecard}
                              </span>
                            )}
                            {stage.eventTemplate && (
                              <span className="text-sm [overflow-wrap:anywhere] text-muted-foreground">
                                Event template: {stage.eventTemplate}
                              </span>
                            )}
                            {stage.automaticEmail && (
                              <span className="text-sm [overflow-wrap:anywhere] text-muted-foreground">
                                {stage.automaticEmail}
                              </span>
                            )}
                          </div>
                        </div>
                        {typeof stage.applicants === 'number' && (
                          <span className="text-muted-foreground sm:flex-[0_0_110px] sm:text-right">
                            {people(applicants)}
                          </span>
                        )}
                        <div className="-ml-2.5 flex basis-full flex-wrap sm:pl-[148px]">
                          <Button
                            data-rename
                            variant="ghost"
                            size="sm"
                            className={`${rowButton} text-link`}
                            aria-label={`Rename ${stage.name}`}
                            onClick={() =>
                              start(
                                { kind: 'rename', id: stage.id },
                                stage.name,
                              )
                            }
                          >
                            Rename
                          </Button>
                          {panelButton(stage, 'scorecard')}
                          {hasEmail && panelButton(stage, 'event')}
                          {/* Together, so that "Delete" is never alone on a line. */}
                          <div className="flex">
                            {panelButton(stage, hasEmail ? 'email' : 'event')}
                            {!fixed && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className={`${rowButton} text-muted-foreground`}
                                aria-label={`Delete ${stage.name}`}
                                disabled={changes.busy}
                                onClick={() => {
                                  if (applicants === 0) {
                                    if (keepsForms(stage.id)) return
                                    start(undefined)
                                    void remove()
                                    return
                                  }
                                  start({ kind: 'delete', id: stage.id })
                                  setTarget(stages[index - 1]!.id)
                                }}
                              >
                                Delete
                              </Button>
                            )}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                  {panelBox(stage, 'scorecard', scorecardPanel)}
                  {panelBox(stage, 'event', eventPanel)}
                  {panelBox(stage, 'email', emailPanel)}
                  {removing && (
                    <div className="mb-3.5 flex flex-wrap items-center gap-3 rounded-[14px] bg-cream px-[18px] py-4 sm:ml-[148px]">
                      <label className="flex min-w-0 flex-[1_1_260px] flex-wrap items-center gap-x-3 gap-y-2">
                        <span className="font-semibold">
                          Move {people(applicants)} to
                        </span>
                        <select
                          value={target}
                          onChange={(event) => setTarget(event.target.value)}
                          className={`${nativeSelectClass} max-w-full`}
                        >
                          {others.map((other) => (
                            <option key={other.id} value={other.id}>
                              {other.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {stage.automaticEmail && (
                        <p id="canceled-emails" className="basis-full">
                          Automatic emails of this stage that are still waiting
                          will be canceled.
                        </p>
                      )}
                      <Button
                        variant="destructive"
                        size="sm"
                        aria-describedby={
                          stage.automaticEmail ? 'canceled-emails' : undefined
                        }
                        disabled={changes.busy}
                        onClick={() => {
                          if (!keepsForms(stage.id)) void remove(target)
                        }}
                      >
                        Move and delete
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="px-3.5"
                        onClick={cancel}
                      >
                        Cancel
                      </Button>
                    </div>
                  )}
                </li>
              )
            })}
          </ol>
          <div
            ref={keepNoteRoom}
            data-table-note={floating ? '' : undefined}
            className={`mt-4 flex flex-col ${floating ? 'sticky bottom-4 z-10 self-start' : ''}`}
          >
            <ListNote
              note={changes.note}
              canUndo={!mode}
              onUndo={async () => {
                const id = movedStage.current
                const ended = await changes.undo()
                if (!ended || !stillAtUndo()) return
                if (id) void focusOn(`${rowOf(id)} [data-rename]`)
                else if (ended === 'refused') void focusOn('[data-add]')
              }}
              className={changes.note ? 'shadow-md' : ''}
            />
          </div>
        </div>
      </Section>
    </div>
  )
}
