import { useState } from 'react'
import { nativeSelectClass } from '#/components/form.tsx'
import { PlusIcon } from '#/components/icons.tsx'
import { Section } from '#/components/page.tsx'
import { ListNote, MoveButtons, moved } from '#/components/sortable-row.tsx'
import type { useListChanges } from '#/components/sortable-row.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { stageNameSchema } from '#/lib/jobs.ts'
import type { StageKind } from '#/lib/jobs.ts'
import { stageColors } from '#/lib/pipeline.ts'

const IDEAS = ['Phone call', 'Test task', 'Team interview', 'Reference check']

type Stage = {
  id: string
  name: string
  kind: StageKind
  /** Leave out for stages that nobody can be in. */
  applicants?: number
}

/** A change to save, and how to take it back when that is possible. */
type Change = { save: () => Promise<unknown>; undo?: () => Promise<unknown> }

const people = (count: number) =>
  `${count} ${count === 1 ? 'applicant' : 'applicants'}`

/** What is being done to the list right now. */
type Mode = { kind: 'add' } | { kind: 'rename' | 'delete'; id: string }

/** The stages of a job, or the default stages of an organization. */
export function StageList({
  title,
  description,
  stages,
  moreIdeas = [],
  changes,
  onAdd,
  onRename,
  onReorder,
  onDelete,
}: {
  title: string
  description: string
  stages: Stage[]
  moreIdeas?: string[]
  changes: ReturnType<typeof useListChanges>
  onAdd: (name: string) => Change
  onRename: (stage: Stage, name: string) => Change
  onReorder: (ids: string[]) => Change
  onDelete: (stage: Stage, moveTo?: string) => Change
}) {
  const [chosen, setMode] = useState<Mode>()
  // Someone else may have deleted the stage meanwhile.
  const mode =
    chosen?.kind === 'add' || stages.some((stage) => stage.id === chosen?.id)
      ? chosen
      : undefined
  const [draft, setDraft] = useState('')
  const [target, setTarget] = useState('')
  const colors = stageColors(stages)
  const last = stages.length - 1

  const start = (next: Mode | undefined, text = '') => {
    setMode(next)
    setDraft(text)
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

  const run = ({ save, undo }: Change, text: string) =>
    changes.run(save, text, undo)

  const ids = stages.map((stage) => stage.id)
  const move = (index: number, by: 1 | -1) => () =>
    run(
      onReorder(moved(ids, index, by)),
      `${stages[index]!.name} moved ${by < 0 ? 'up' : 'down'}.`,
    )

  async function add() {
    const name = checkName()
    if (!name) return
    if (await run(onAdd(name), `${name} added.`)) close()
  }

  const adding = mode?.kind === 'add'
  const addRow = (
    <div className="border-b border-border py-3 sm:pl-[104px]">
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
    <div>
      <Section title={title} description={description}>
        <div className="flex flex-col">
          <ol className="border-t-[1.5px] border-foreground">
            {stages.map((stage, index) => {
              const { applicants = 0 } = stage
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

              return (
                <li key={stage.id} className="border-b border-border">
                  {index === last && addRow}
                  <div className="flex min-h-[68px] flex-wrap items-center gap-x-3 gap-y-1">
                    <MoveButtons
                      locked={fixed}
                      upLabel={`Move ${stage.name} up`}
                      downLabel={`Move ${stage.name} down`}
                      onUp={
                        index > 1 && !changes.busy ? move(index, -1) : undefined
                      }
                      onDown={
                        index < last - 1 && !changes.busy
                          ? move(index, 1)
                          : undefined
                      }
                    />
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
                        <div className="flex min-w-0 flex-[1_1_200px] items-center gap-3">
                          <span
                            aria-hidden
                            className="size-2.5 shrink-0 rounded-full"
                            style={{ background: colors[index] }}
                          />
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
                          </div>
                        </div>
                        {stage.applicants !== undefined && (
                          <span className="text-muted-foreground sm:flex-[0_0_110px] sm:text-right">
                            {people(applicants)}
                          </span>
                        )}
                        <div className="flex gap-2 sm:flex-[0_0_176px]">
                          <Button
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
                  {removing && (
                    <div className="mb-3.5 flex flex-wrap items-center gap-3 rounded-[14px] bg-cream px-[18px] py-4 sm:ml-[104px]">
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
          <ListNote
            note={changes.note}
            canUndo={!mode}
            onUndo={changes.undo}
            className="mt-4"
          />
        </div>
      </Section>
    </div>
  )
}
