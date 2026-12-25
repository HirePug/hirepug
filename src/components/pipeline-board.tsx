import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { toast } from 'sonner'
import { errorMessage } from '#/components/form.tsx'
import { NextIcon } from '#/components/icons.tsx'
import { formatDate } from '#/components/time.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import {
  changeApplication,
  pipelineQuery,
} from '#/lib/functions/applications.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import type { stageKinds } from '#/lib/jobs.ts'
import { appliedAgo, stageColors, stageHint } from '#/lib/pipeline.ts'

export type Stage = {
  id: string
  name: string
  kind: (typeof stageKinds)[number]
}
export type Card = {
  id: string
  fullName: string
  stageId: string
  appliedAt: Date
}
/** Where a card goes: a stage, out of the pipeline, or back into it. */
export type Target = Stage | 'reject' | 'restore'
export type BoardChange = { card: Card; to: Target; undo?: boolean }

// More cards at once make the page slow.
const CARDS_SHOWN = 50

/**
 * Moves or rejects a card at once, and puts it back if the server refuses.
 * `onDone` hears about every change that worked.
 */
export function useBoardChange(
  jobId: string,
  onDone: (change: BoardChange) => void,
) {
  const queryClient = useQueryClient()
  const { queryKey } = pipelineQuery(jobId)
  const mutationKey = ['move-application', jobId]
  const update = (change: (cards: Card[]) => Card[]) =>
    queryClient.setQueryData(queryKey, (cards) => cards && change(cards))
  const place = (id: string, stageId: string) =>
    update((cards) =>
      cards.map((card) => (card.id === id ? { ...card, stageId } : card)),
    )
  return useMutation({
    mutationKey,
    mutationFn: ({ card, to }: BoardChange) =>
      changeApplication(
        card.id,
        to === 'reject'
          ? { action: 'reject', reasonId: '', details: '' }
          : to === 'restore'
            ? { action: 'restore' }
            : { action: 'move', stageId: to.id },
      ),
    onMutate: async ({ card, to }) => {
      await queryClient.cancelQueries({ queryKey })
      if (to === 'reject') {
        update((cards) => cards.filter((other) => other.id !== card.id))
      } else if (to !== 'restore') {
        place(card.id, to.id)
      }
    },
    onSuccess: (_, change) => onDone(change),
    onError: (error, { card, to }) => {
      if (to === 'reject') {
        update((cards) => [...cards.filter((c) => c.id !== card.id), card])
      } else if (to !== 'restore') {
        place(card.id, card.stageId)
      }
      toast.error(errorMessage(error))
    },
    onSettled: () => {
      // Reloading during another move would make that card jump back.
      if (queryClient.isMutating({ mutationKey }) === 1) {
        return queryClient.invalidateQueries({ queryKey: jobsKey })
      }
    },
  })
}

export function PipelineBoard({
  stages,
  cards,
  onChange,
}: {
  stages: Stage[]
  /** In the order to show them. */
  cards: Card[]
  onChange: (change: BoardChange) => void
}) {
  const [dragged, setDragged] = useState<Card>()
  // The card moved with the menu. It keeps the focus in its new column.
  const focused = useRef<string>(undefined)
  const colors = stageColors(stages)
  const targets = stages.map((stage, index) => ({
    ...stage,
    color: colors[index]!,
  }))

  // Down each column, one after the other.
  const steps = stages.flatMap((stage) =>
    cards.filter((card) => card.stageId === stage.id).map((card) => card.id),
  )

  return (
    <div className="-mx-1 overflow-x-auto px-1 pb-1">
      <div
        className="grid min-h-[420px] gap-3"
        style={{
          gridTemplateColumns: `repeat(${stages.length}, minmax(196px, 1fr))`,
        }}
      >
        {targets.map((stage, index) => (
          <Column
            key={stage.id}
            stage={stage}
            dragging={dragged !== undefined}
            cards={cards.filter((card) => card.stageId === stage.id)}
            onDrop={
              dragged && dragged.stageId !== stage.id
                ? () => onChange({ card: dragged, to: stage })
                : undefined
            }
          >
            {(card) => (
              <CardItem
                key={card.id}
                card={card}
                steps={steps}
                targets={targets.filter((other) => other.id !== stage.id)}
                next={targets[index + 1]?.id}
                focused={focused}
                onDrag={setDragged}
                onChange={(to) => {
                  focused.current = card.id
                  onChange({ card, to })
                }}
              />
            )}
          </Column>
        ))}
      </div>
    </div>
  )
}

function Dot({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="size-2.5 shrink-0 rounded-full"
      style={{ background: color }}
    />
  )
}

function Column({
  stage,
  cards,
  dragging,
  onDrop,
  children,
}: {
  stage: Stage & { color: string }
  cards: Card[]
  dragging: boolean
  /** Missing when the dragged card cannot go here. */
  onDrop?: () => void
  children: (card: Card) => React.ReactNode
}) {
  const [over, setOver] = useState(false)
  const [shown, setShown] = useState(CARDS_SHOWN)
  const headingId = `stage-${stage.id}`
  return (
    <section
      aria-labelledby={`${headingId} ${headingId}-count`}
      className={`flex flex-col gap-2 rounded-2xl px-2 pb-2 ${dragging ? 'bg-tint-strong' : 'bg-tint'} ${onDrop && over ? 'ring-2 ring-primary' : ''}`}
      onDragOver={(event) => {
        if (!onDrop) return
        // Tells the browser that the card can be dropped here.
        event.preventDefault()
        setOver(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOver(false)
        }
      }}
      onDrop={(event) => {
        event.preventDefault()
        setOver(false)
        onDrop?.()
      }}
    >
      <div className="flex h-12 items-center gap-2 px-2">
        <Dot color={stage.color} />
        <h2
          id={headingId}
          className="min-w-0 flex-1 truncate text-base font-bold"
        >
          {stage.name}
        </h2>
        <span
          id={`${headingId}-count`}
          className="font-semibold text-muted-foreground"
        >
          {cards.length}
        </span>
      </div>
      {cards.length === 0 ? (
        <p className="mx-2 my-1 text-[15px] leading-[1.4] text-muted-foreground">
          {stageHint(stage)}
        </p>
      ) : (
        <ul className="grid gap-2">{cards.slice(0, shown).map(children)}</ul>
      )}
      {cards.length > shown && (
        <Button
          variant="ghost"
          size="sm"
          className="w-full"
          onClick={() => setShown(shown + CARDS_SHOWN)}
        >
          Show more
        </Button>
      )}
    </section>
  )
}

function CardItem({
  card,
  steps,
  targets,
  next,
  focused,
  onDrag,
  onChange,
}: {
  card: Card
  /** Everyone on the board, to step through on the application's page. */
  steps: string[]
  targets: (Stage & { color: string })[]
  /** The stage after this card's one. */
  next?: string
  focused: RefObject<string | undefined>
  onDrag: (card: Card | undefined) => void
  onChange: (to: Target) => void
}) {
  const menu = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (focused.current !== card.id) return
    focused.current = undefined
    menu.current?.focus()
  }, [card.id, focused])

  return (
    <li
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move'
        // Firefox starts dragging only when there is data.
        event.dataTransfer.setData('text/plain', card.fullName)
        onDrag(card)
      }}
      onDragEnd={() => onDrag(undefined)}
      className="flex min-h-[60px] cursor-grab items-center rounded-xl border border-sidebar-border bg-background py-1.5 pr-0.5 pl-[11px] active:cursor-grabbing"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-px">
        <Link
          to="/dashboard/applications/$applicationId"
          params={{ applicationId: card.id }}
          state={{ steps }}
          // Otherwise the browser drags the link instead of the card.
          draggable={false}
          className="leading-tight font-semibold break-words hover:text-primary"
        >
          {card.fullName}
        </Link>
        <span
          title={formatDate(card.appliedAt)}
          className="text-sm whitespace-nowrap text-muted-foreground"
        >
          {appliedAgo(card.appliedAt)}
        </span>
      </div>
      {/* The way to move a card with a keyboard or on a phone. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={menu}
            variant="ghost"
            size="icon"
            className="text-link hover:bg-tint-strong"
            aria-label={`Move ${card.fullName} to another stage`}
          >
            <NextIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-46">
          <DropdownMenuLabel className="px-3 pt-2 pb-1 font-normal text-muted-foreground">
            Move to
          </DropdownMenuLabel>
          {targets.map((stage) => (
            <DropdownMenuItem
              key={stage.id}
              className={`gap-2.5 whitespace-nowrap focus:bg-tint-strong ${stage.id === next ? 'bg-tint' : ''}`}
              onSelect={() => onChange(stage)}
            >
              <Dot color={stage.color} />
              <span className="flex-1">{stage.name}</span>
              {stage.id === next && (
                <span className="text-sm text-link">Next</span>
              )}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator className="mx-0 mt-1.5 mb-0 bg-sidebar-border" />
          <DropdownMenuItem
            variant="destructive"
            className="font-semibold"
            onSelect={() => onChange('reject')}
          >
            Reject
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  )
}
