import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'
import { nativeSelectClass } from '#/components/form.tsx'
import { PlusIcon } from '#/components/icons.tsx'
import { Section } from '#/components/page.tsx'
import {
  ListNote,
  MoveButtons,
  moved,
  useListChanges,
} from '#/components/sortable-row.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import {
  deleteStage,
  jobQuery,
  reorder,
  saveStage,
} from '#/lib/functions/jobs.ts'
import { stageColors } from '#/lib/pipeline.ts'

export const Route = createFileRoute('/_app/dashboard/jobs/$jobId/stages')({
  component: Stages,
})

const IDEAS = ['Phone call', 'Test task', 'Team interview', 'Reference check']

const people = (count: number) =>
  `${count} ${count === 1 ? 'applicant' : 'applicants'}`

/** What is being done to the list right now. */
type Mode = { kind: 'add' } | { kind: 'rename' | 'delete'; id: string }

function Stages() {
  const { jobId } = Route.useParams()
  const {
    data: { stages },
  } = useSuspenseQuery(jobQuery(jobId))
  const changes = useListChanges()
  const [mode, setMode] = useState<Mode>()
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
    return name
  }
  const keys = (save: () => void) => (event: React.KeyboardEvent) => {
    if (event.key === 'Enter') save()
    if (event.key === 'Escape') cancel()
  }

  const ids = stages.map((stage) => stage.id)
  const move = (index: number, by: 1 | -1) => () =>
    changes.run(
      () =>
        reorder({
          data: { jobId, list: 'stages', ids: moved(ids, index, by) },
        }),
      `${stages[index]!.name} moved ${by < 0 ? 'up' : 'down'}.`,
      () => reorder({ data: { jobId, list: 'stages', ids } }),
    )

  async function add() {
    const name = checkName()
    if (!name) return
    let id = ''
    const done = await changes.run(
      async () => {
        id = await saveStage({ data: { jobId, name } })
      },
      `${name} added.`,
      () => deleteStage({ data: { jobId, stageId: id } }),
    )
    if (done) setMode(undefined)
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
            {IDEAS.filter(
              (idea) =>
                !stages.some(
                  (stage) => stage.name.toLowerCase() === idea.toLowerCase(),
                ),
            ).map((idea) => (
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
      <Section
        title="Pipeline stages"
        description="The steps people go through for this job. Changes are saved as you make them."
      >
        <div className="flex flex-col">
          <ol className="border-t-[1.5px] border-foreground">
            {stages.map((stage, index) => {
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
                const save = (to: string) => () =>
                  saveStage({ data: { jobId, stageId: stage.id, name: to } })
                const done = await changes.run(
                  save(name),
                  `${stage.name} is now called ${name}.`,
                  save(stage.name),
                )
                if (done) setMode(undefined)
              }
              async function remove(moveTo?: string) {
                const to = stages.find((other) => other.id === moveTo)
                const done = await changes.run(
                  () =>
                    deleteStage({ data: { jobId, stageId: stage.id, moveTo } }),
                  to
                    ? `${stage.name} deleted. ${people(stage.applicants)} moved to ${to.name}.`
                    : `${stage.name} deleted.`,
                )
                if (done) setMode(undefined)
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
                        <span className="text-muted-foreground sm:flex-[0_0_110px] sm:text-right">
                          {people(stage.applicants)}
                        </span>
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
                                if (stage.applicants === 0) {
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
                          Move {people(stage.applicants)} to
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
