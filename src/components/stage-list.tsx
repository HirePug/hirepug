import { useRouter } from '@tanstack/react-router'
import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { sayNotSaved } from '#/components/actions.tsx'
import { useUnsavedQuestion } from '#/components/candidate-stepper.tsx'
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
}

/** A change to save, and how to take it back when that is possible. */
type Change = { save: () => Promise<unknown>; undo?: () => Promise<unknown> }

/** What the form for the scorecard of a stage gets. */
export type ScorecardPanel = {
  /** While something is saved. */
  busy: boolean
  /** Closes the form, unless it throws what went wrong. */
  onSave: (change: Change, isRemoved: boolean) => Promise<void>
  onCancel: () => void
}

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
  // The stage that was moved, or whose scorecard was saved, while that can be
  // undone. It gets the focus after Undo.
  const movedStage = useRef<string>(undefined)

  const [chosen, setMode] = useState<Mode>()
  // Someone else may have deleted the stage meanwhile.
  const mode =
    chosen?.kind === 'add' || stages.some((stage) => stage.id === chosen?.id)
      ? chosen
      : undefined
  const [draft, setDraft] = useState('')
  const [target, setTarget] = useState('')
  const last = stages.length - 1
  /** The stages whose scorecard is open. Apart from `mode`, so that what is typed
   * there stays while the list changes. */
  const [open, setOpen] = useState<string[]>([])
  // One that is gone would open again by itself with a new stage of that id, which
  // is the name in the default stages.
  if (open.some((id) => !saved.some((stage) => stage.id === id))) {
    setOpen(open.filter((id) => saved.some((stage) => stage.id === id)))
  }
  const isOpenPage = useIsOpen()
  /** Whether a scorecard is being saved, also after its panel was closed. */
  const saving = useRef(false)
  useUnsavedQuestion(saving)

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

  const panelOf = ({ id, name }: Stage): ScorecardPanel => {
    const onCancel = () => {
      setOpen((now) => now.filter((other) => other !== id))
      void focusOn(`${rowOf(id)} [data-scorecard]`)
    }
    return {
      busy: changes.busy,
      onCancel,
      onSave: async ({ save, undo }, isRemoved) => {
        const list = root.current
        let refused = ''
        movedStage.current = id
        saving.current = true
        const done = await changes.run(
          save,
          `Scorecard of ${name} ${isRemoved ? 'removed' : 'saved'}.`,
          undo,
          (message) => (refused = message),
        )
        await dataShown()
        saving.current = false
        const isOpen = list?.querySelector(`${rowOf(id)} form`)
        if (done) {
          if (isOpen) onCancel()
          return
        }
        if (!isOpenPage(list)) {
          sayNotSaved(`The scorecard of ${name} was not saved.`, refused)
        }
        // Closed meanwhile, or someone else deleted the stage.
        else if (!isOpen) changes.say(refused)
        throw new Error(refused)
      },
    }
  }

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
    if (await run(onAdd(name), `${name} added.`)) close()
  }

  const adding = mode?.kind === 'add'
  const addRow = (
    <div className="border-b border-border py-3 sm:pl-[148px]">
      {adding ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="Name of the new stage"
              placeholder="For example, Portfolio review"
              autoFocus
              value={draft}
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
                const done = await run(
                  onRename(stage, name),
                  `${stage.name} is now called ${name}.`,
                )
                if (done) close()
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
                      <div className="flex flex-[1_1_300px] flex-wrap items-center gap-2 py-2">
                        <Input
                          aria-label="Stage name"
                          autoFocus
                          value={draft}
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
                                {stage.scorecard}
                              </span>
                            )}
                          </div>
                        </div>
                        {typeof stage.applicants === 'number' && (
                          <span className="text-muted-foreground sm:flex-[0_0_110px] sm:text-right">
                            {people(applicants)}
                          </span>
                        )}
                        <div className="-ml-3.5 flex basis-full flex-wrap sm:pl-[148px]">
                          <Button
                            data-rename
                            variant="ghost"
                            size="sm"
                            className="px-3.5 text-link"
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
                          <Button
                            data-scorecard
                            variant="ghost"
                            size="sm"
                            className="px-3.5 text-link"
                            aria-label={`Scorecard of ${stage.name}`}
                            aria-expanded={open.includes(stage.id)}
                            // A form opened during a save would start with the
                            // old values.
                            disabled={changes.busy}
                            onClick={() => {
                              if (open.includes(stage.id)) {
                                return void focusOn(
                                  `${rowOf(stage.id)} form :is(input, select)`,
                                )
                              }
                              changes.say()
                              setOpen([...open, stage.id])
                            }}
                          >
                            Scorecard
                          </Button>
                          {!fixed && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="px-3.5 text-muted-foreground"
                              aria-label={`Delete ${stage.name}`}
                              disabled={changes.busy}
                              onClick={() => {
                                if (applicants === 0) {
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
                      </>
                    )}
                  </div>
                  {open.includes(stage.id) && (
                    <div className="mb-3.5 rounded-[14px] bg-tint px-[18px] py-4 sm:ml-[148px]">
                      {scorecardPanel(stage.id, panelOf(stage))}
                    </div>
                  )}
                  {removing && (
                    <div className="mb-3.5 flex flex-wrap items-center gap-3 rounded-[14px] bg-cream px-[18px] py-4 sm:ml-[148px]">
                      <label className="flex flex-[1_1_260px] flex-wrap items-center gap-x-3 gap-y-2">
                        <span className="font-semibold">
                          Move {people(applicants)} to
                        </span>
                        <select
                          value={target}
                          onChange={(event) => setTarget(event.target.value)}
                          className={nativeSelectClass}
                        >
                          {others.map((other) => (
                            <option key={other.id} value={other.id}>
                              {other.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <Button
                        variant="destructive"
                        size="sm"
                        disabled={changes.busy}
                        onClick={() => remove(target)}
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
