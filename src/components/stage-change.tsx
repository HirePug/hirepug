import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { Ref, RefObject } from 'react'
import { toast } from 'sonner'
import { errorMessage } from '#/components/form.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  changeApplication,
  isFinalRefusal,
  pipelineQuery,
} from '#/lib/functions/applications.ts'
import type {
  getPipeline,
  listApplications,
} from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import {
  asSentence,
  automaticEmailsText,
  withAutomaticEmails,
} from '#/lib/email-limit.ts'
import type { AutomaticEmails } from '#/lib/email-limit.ts'
import type { stageKinds } from '#/lib/jobs.ts'

export type Stage = {
  id: string
  name: string
  kind: (typeof stageKinds)[number]
}
/** An application, on the board or in a table. */
export type Card = {
  id: string
  jobId: string
  fullName: string
  stageId: string
  appliedAt: Date
}
export type BoardCard = Awaited<ReturnType<typeof getPipeline>>[number]
/** Where a card goes: a stage, out of the pipeline, or back into it. */
export type Target = Stage | 'reject' | 'restore'
export type StageChange = {
  card: Card
  to: Target
  /** The change that this one reverses. */
  undoes?: Last
}
/** The last change, which can be undone. */
type Last = StageChange & { from: Stage; automatic?: AutomaticEmails }
export type StageChanges = ReturnType<typeof useStageChanges>

const mutationKey = ['move-application']
export const tablesKey = [...jobsKey, 'applications']

/** What the last Undo said. Not undefined, which would dismiss all messages. */
let movedBack: string | number = ''
/** The last change, while no other has started since, on any page. */
let latest: StageChange | undefined

/** For when the next change starts: what an Undo said, or still would say once
 * it is saved, can be untrue from then on. */
export const closeMovedBack = () => {
  latest = undefined
  toast.dismiss(movedBack)
}

/**
 * Moves or rejects one person at once, on the board and in the tables, and
 * puts them back if the server refuses. Remembers the last change to undo it.
 */
export function useStageChanges(
  /** All stages of the jobs that are shown. */
  stages: Stage[],
  /** The Undo button of the board. A table looks after its own. */
  undoButton?: RefObject<HTMLButtonElement | null>,
) {
  const queryClient = useQueryClient()
  const [last, setLast] = useState<Last>()
  // The applications with a change on its way, the latest one at the end.
  const [saving, setSaving] = useState<string[]>([])
  // On the board, the card that gets the focus when it comes into a column.
  // After an Undo, the column of that stage opens for it as far as needed.
  const focusNext = useRef<{ id: string; backTo?: string }>(undefined)
  // The card whose Undo gets the focus once it can be clicked.
  const undoNext = useRef<string>(undefined)
  // The card that had the focus when its change was refused. It gets it once more
  // when the reload puts it in another column, where a teammate has moved it.
  const refused = useRef<string>(undefined)
  const [reloaded, setReloaded] = useState<string>()

  const update = (jobId: string, change: (cards: BoardCard[]) => BoardCard[]) =>
    queryClient.setQueryData(
      pipelineQuery(jobId).queryKey,
      (cards) => cards && change(cards),
    )
  const place = ({ id, jobId }: Card, stageId: string) => {
    update(jobId, (cards) =>
      cards.map((card) => (card.id === id ? { ...card, stageId } : card)),
    )
    const stage = stages.find((other) => other.id === stageId)
    if (!stage) return
    queryClient.setQueriesData<Awaited<ReturnType<typeof listApplications>>>(
      { queryKey: tablesKey },
      (result) =>
        result && {
          ...result,
          rows: result.rows.map((row) =>
            row.id === id
              ? {
                  ...row,
                  stageId,
                  stage: stage.name,
                  stageKind: stage.kind,
                  status: stage.kind === 'hired' ? 'hired' : 'active',
                }
              : row,
          ),
        },
    )
  }

  const { mutate: change } = useMutation({
    mutationKey,
    // One after the other, so the last change made is also the last one saved.
    scope: { id: 'move-application' },
    // Fails without a connection, instead of waiting for one.
    networkMode: 'always',
    mutationFn: ({ card, to, undoes }: StageChange) =>
      changeApplication(
        card.id,
        to === 'reject'
          ? { action: 'reject', reasonId: '', details: '' }
          : to === 'restore'
            ? { action: 'restore' }
            : { action: 'move', stageId: to.id, isUndo: undoes !== undefined },
      ),
    onMutate: async (started) => {
      const { card, to } = started
      closeMovedBack()
      latest = started
      setSaving((ids) => [...ids, card.id])
      await Promise.all([
        queryClient.cancelQueries({
          queryKey: pipelineQuery(card.jobId).queryKey,
        }),
        // Only what is on the screen: a page that is loading would fail.
        queryClient.cancelQueries({ queryKey: tablesKey, type: 'active' }),
      ])
      if (to === 'reject') {
        const rejected = queryClient
          .getQueryData(pipelineQuery(card.jobId).queryKey)
          ?.find((other) => other.id === card.id)
        update(card.jobId, (cards) =>
          cards.filter((other) => other.id !== card.id),
        )
        return rejected
      } else if (to !== 'restore') {
        place(card, to.id)
      }
    },
    onSuccess: ({ automatic }, done) => {
      // An undo needs no undo of its own.
      if (done.undoes) {
        if (
          automatic &&
          typeof done.to === 'object' &&
          // No other change has started since.
          latest === done
        ) {
          movedBack = toast.success(
            withAutomaticEmails(
              `${done.card.fullName} moved back to ${done.to.name}`,
              automatic,
            ),
          )
        }
        return
      }
      const from = stages.find((stage) => stage.id === done.card.stageId)
      setLast(from && { ...done, from, automatic })
      // The card has not come into a column: it was rejected, or it is one of
      // those after "Show more".
      const gone = focusNext.current?.id === done.card.id
      undoNext.current = gone ? done.card.id : undefined
      if (gone) focusNext.current = undefined
    },
    onError: (error, { card, to, undoes }, rejected) => {
      undoNext.current = undefined
      const menu = document.getElementById(stageMenuId(card.id))
      if (menu && menu === document.activeElement) {
        // It loses the focus when it goes back to its column.
        focusNext.current = { id: card.id }
        refused.current = card.id
        focusMenu(menu)
      }
      if (rejected) {
        update(card.jobId, (cards) => [
          ...cards.filter((c) => c.id !== card.id),
          rejected,
        ])
      } else if (typeof to === 'object') {
        place(card, card.stageId)
      }
      const message = errorMessage(error)
      // To try again. A newer change still on its way replaces it.
      if (undoes && !isFinalRefusal(message)) {
        setLast(undoes)
        undoNext.current = card.id
        focusNext.current = undefined
      }
      toast.error(message)
    },
    onSettled: (_data, _error, { card }) => {
      // Reloading during another move would make that card jump back.
      if (queryClient.isMutating({ mutationKey }) === 1) {
        // Rows still loading for the first time can be from before the change,
        // and invalidating does not ask for those again.
        void queryClient.cancelQueries({ queryKey: tablesKey, type: 'active' })
        const id = refused.current
        refused.current = undefined
        void queryClient
          .invalidateQueries({ queryKey: jobsKey })
          .then(() => setReloaded(id))
      }
      setSaving((ids) =>
        ids.filter((_id, index) => index !== ids.indexOf(card.id)),
      )
    },
  })

  const clear = () => setLast(undefined)

  function undo() {
    if (!last) return
    clear()
    focusNext.current = { id: last.card.id, backTo: last.from.id }
    if (last.to === 'reject') {
      change({ card: last.card, to: 'restore', undoes: last })
    } else if (last.to !== 'restore') {
      change({
        card: { ...last.card, stageId: last.to.id },
        to: last.from,
        undoes: last,
      })
    }
  }

  // :focus-visible does not tell: it also fits a menu that a click has opened.
  const keyboard = useRef(false)
  useEffect(() => {
    const listener = new AbortController()
    for (const type of ['keydown', 'pointerdown'] as const) {
      window.addEventListener(
        type,
        () => (keyboard.current = type === 'keydown'),
        { capture: true, signal: listener.signal },
      )
    }
    return () => listener.abort()
  }, [])
  /** Gives the menu of a card or a row, a name, or Undo, the focus.
   * With a mouse or a tap, the page stays where it is. With the keyboard, it
   * scrolls as far as needed to show it, on the board with the whole card, and
   * above a message that stays. */
  function focusMenu(menu: HTMLElement) {
    menu.focus({ preventScroll: true })
    // The note is in view already, but scrolling to it would go down the page.
    if (!keyboard.current || menu.closest('[data-table-note]')) return
    const root = document.documentElement
    const show = () =>
      (menu.closest('li') ?? menu).scrollIntoView({ block: 'nearest' })
    // As after Tab, see `src/styles.css`.
    root.toggleAttribute('data-tabbing', true)
    show()
    // The message goes up a moment later, for the note or for why it was refused.
    const top = () => root.style.getPropertyValue('--message-top')
    let before = top()
    const moves = new MutationObserver(() => {
      if (top() === before) return
      before = top()
      if (document.activeElement === menu) show()
    })
    moves.observe(root, { attributeFilter: ['style'] })
    // Until the person goes on.
    const next = new AbortController()
    next.signal.addEventListener('abort', () => moves.disconnect())
    for (const type of ['keydown', 'pointerdown', 'wheel'])
      window.addEventListener(type, () => next.abort(), {
        capture: true,
        signal: next.signal,
      })
  }

  /** Gives a name the focus after the last "Show more". The Enter that pressed
   * the button, held or pressed twice, does not open the person. */
  function focusName(name: HTMLElement) {
    focusMenu(name)
    const start = performance.now()
    const guard = new AbortController()
    name.addEventListener(
      'keydown',
      (event) => {
        // Chrome opens no link with a held key, but Firefox and Safari do.
        const same = event.repeat || performance.now() - start < 500
        if (event.key === 'Enter' && same) event.preventDefault()
      },
      { signal: guard.signal },
    )
    name.addEventListener('blur', () => guard.abort(), { once: true })
  }

  // Undo is a new button, without the focus.
  useEffect(() => {
    const id = undoNext.current
    if (saving.length > 0 || !id) return
    undoNext.current = undefined
    if (
      undoButton?.current &&
      // An Undo that fails can come before the card leaves its column again.
      document.activeElement?.matches(`body, #${stageMenuId(id)}`)
    ) {
      focusMenu(undoButton.current)
    }
  }, [saving, undoButton])

  useEffect(() => {
    if (!reloaded) return
    setReloaded(undefined)
    const menu = document.getElementById(stageMenuId(reloaded))
    if (menu && document.activeElement === document.body) focusMenu(menu)
  }, [reloaded])

  return {
    last,
    saving,
    change,
    undo,
    clear,
    focusNext,
    focusMenu,
    focusName,
  }
}

/** Leaves the cards or rows that have come after a click on "Show more" alone
 * when its double click lands on them. */
export function ignoreDoubleClick(
  showMore: { detail: number; timeStamp: number },
  added: Element[],
) {
  // Pressed with the keyboard.
  if (showMore.detail === 0) return
  let ignored = false
  const guard = new AbortController()
  for (const type of ['pointerdown', 'mousedown', 'click'] as const) {
    window.addEventListener(
      type,
      (event) => {
        // The click belongs to the press before it, however long that was.
        if (type === 'pointerdown') {
          const { target, timeStamp } = event
          const soon = timeStamp - showMore.timeStamp < 500
          if (!soon) guard.abort()
          ignored =
            soon &&
            target instanceof Node &&
            added.some((element) => element.contains(target))
        }
        // Not a click made with the keyboard.
        if (!ignored || (type === 'click' && event.detail === 0)) return
        event.preventDefault()
        event.stopPropagation()
      },
      { capture: true, signal: guard.signal },
    )
  }
}

/** What changed last, with an Undo button. */
function ChangeNote({
  changes: { last, saving, undo },
  button,
}: {
  changes: StageChanges
  button?: Ref<HTMLButtonElement>
}) {
  if (!last) return null
  return (
    <div className="flex min-h-12 items-center gap-2 rounded-3xl bg-tint py-0.5 pr-1 pl-[18px]">
      <span className="min-w-0 py-1.5 font-semibold [overflow-wrap:anywhere]">
        {typeof last.to === 'object' ? (
          <>
            {last.card.fullName} moved to{' '}
            {/* On a phone, a long name would make the note cover the cards. */}
            <span className="max-sm:inline-block max-sm:max-w-full max-sm:truncate max-sm:align-bottom">
              {last.automatic ? asSentence(last.to.name) : last.to.name}
            </span>
            {last.automatic && ` ${automaticEmailsText(last.automatic)}`}
          </>
        ) : (
          `${last.card.fullName} rejected`
        )}
      </span>
      <Button
        ref={button}
        variant="secondary"
        size="sm"
        // Turns grey only when saving takes long.
        className="disabled:delay-300"
        // The change on its way becomes the last one.
        disabled={saving.length > 0}
        onClick={undo}
      >
        Undo
      </Button>
    </div>
  )
}

/** The id of the menu that changes an application's stage. */
export const stageMenuId = (applicationId: string) => `stage-${applicationId}`

/** The id of the link with someone's name in a table. */
export const nameId = (applicationId: string) => `name-${applicationId}`

/** The note under the board or a table, in view wherever that is scrolled to.
 * It is there before it has text, for screen readers. */
export function FloatingChangeNote({
  changes,
  button,
}: {
  changes: StageChanges
  button: Ref<HTMLButtonElement>
}) {
  const { last, focusMenu } = changes
  const note = useRef<HTMLDivElement>(null)
  // The note comes over the lowest cards or rows.
  useEffect(() => {
    if (!last || !note.current) return
    const { style } = document.documentElement
    // At least 8rem, more for long names.
    style.setProperty(
      '--note-room',
      `max(8rem, ${note.current.offsetHeight + 24}px)`,
    )
    const menu = document.getElementById(stageMenuId(last.card.id))
    if (menu && menu === document.activeElement) focusMenu(menu)
    return () => {
      style.removeProperty('--note-room')
    }
  }, [last])

  return (
    <div
      ref={note}
      role="status"
      data-table-note
      className="sticky bottom-3 z-20 max-w-full self-start rounded-3xl shadow-[0_8px_24px_rgb(20_50_90/0.18)] peer-data-dragging:pointer-events-none empty:-mt-6"
    >
      <ChangeNote changes={changes} button={button} />
    </div>
  )
}

/** The note under a table. */
export function TableChangeNote({
  changes,
  rows,
  loading,
}: {
  changes: StageChanges
  rows: { id: string }[]
  loading: boolean
}) {
  const { last, saving, focusMenu } = changes
  const button = useRef<HTMLButtonElement>(null)
  const changed = useRef<string>(undefined)
  // The focus is lost when its row moves or leaves, and when Undo goes away.
  useEffect(() => {
    changed.current = saving.at(-1) ?? changed.current
    if (!changed.current) return
    if (document.activeElement === document.body) {
      const target =
        document.getElementById(stageMenuId(changed.current)) ?? button.current
      if (target) focusMenu(target)
    }
    // Later reloads leave the focus alone.
    if (saving.length === 0 && !loading) changed.current = undefined
  }, [last, saving, rows, loading])

  return <FloatingChangeNote changes={changes} button={button} />
}
