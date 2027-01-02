import { Link, useHydrated } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import { NextIcon, VideoIcon } from '#/components/icons.tsx'
import { ignoreDoubleClick, stageMenuId } from '#/components/stage-change.tsx'
import type {
  BoardCard,
  Stage,
  StageChanges,
  Target,
} from '#/components/stage-change.tsx'
import { TagList, TagPicker } from '#/components/tags.tsx'
import { StageDot } from '#/components/stage-dot.tsx'
import {
  formatDate,
  formatLocal,
  useTimeZone,
  viewerTimeZone,
} from '#/components/time.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import { isLink } from '#/lib/interviews.ts'
import { appliedAgo, stageHint } from '#/lib/pipeline.ts'
import { dayIn, describeDay } from '#/lib/schedule.ts'

// More cards at once make the page slow.
const CARDS_SHOWN = 50

export function PipelineBoard({
  stages,
  cards,
  canEdit,
  canMove,
  changes: { change, focusNext, focusMenu, focusName },
}: {
  stages: Stage[]
  /** In the order to show them. */
  cards: BoardCard[]
  /** Whether the viewer may change the stages. */
  canEdit: boolean
  /** Whether they may move and reject people. */
  canMove: boolean
  changes: StageChanges
}) {
  const [picked, setDragged] = useState<BoardCard>()
  const dragged = cards.find(
    (card) => card.id === picked?.id && card.stageId === picked.stageId,
  )
  // The browser does not say that a drag ended when its card has gone. The
  // card can come back later.
  if (picked && !dragged) setDragged(undefined)
  const targets = stages.map((stage, position) => ({ ...stage, position }))

  // Down each column, one after the other.
  const steps = stages.flatMap((stage) =>
    cards.filter((card) => card.stageId === stage.id).map((card) => card.id),
  )

  return (
    <div
      // For the note, which lets a dragged card through to the columns.
      data-dragging={dragged ? '' : undefined}
      className="peer -mx-1 overflow-x-auto px-1 pb-1"
    >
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
            canEdit={canEdit}
            canMove={canMove}
            dragging={dragged !== undefined}
            focusNext={focusNext}
            focusName={focusName}
            cards={cards.filter((card) => card.stageId === stage.id)}
            onDrop={
              dragged && dragged.stageId !== stage.id
                ? () => {
                    setDragged(undefined)
                    change({ card: dragged, to: stage })
                  }
                : undefined
            }
          >
            {(card) => (
              <CardItem
                key={card.id}
                card={card}
                steps={steps}
                canMove={canMove}
                targets={targets.filter((other) => other.id !== stage.id)}
                next={targets[index + 1]?.id}
                focusNext={focusNext}
                focusMenu={focusMenu}
                onDrag={setDragged}
                onChange={(to) => {
                  focusNext.current = { id: card.id }
                  change({ card, to })
                }}
              />
            )}
          </Column>
        ))}
      </div>
    </div>
  )
}

function Column({
  stage,
  cards,
  canEdit,
  canMove,
  dragging,
  focusNext,
  focusName,
  onDrop,
  children,
}: {
  stage: Stage & { position: number }
  cards: BoardCard[]
  canEdit: boolean
  canMove: boolean
  dragging: boolean
  focusNext: StageChanges['focusNext']
  focusName: StageChanges['focusName']
  /** Missing when the dragged card cannot go here. */
  onDrop?: () => void
  children: (card: BoardCard) => React.ReactNode
}) {
  const [over, setOver] = useState(false)
  const [shown, setShown] = useState(CARDS_SHOWN)
  // An Undo can bring back a card that comes after "Show more".
  useEffect(() => {
    const next = focusNext.current
    if (next?.backTo !== stage.id) return
    const place = cards.findIndex((card) => card.id === next.id) + 1
    if (place > shown) setShown(Math.ceil(place / CARDS_SHOWN) * CARDS_SHOWN)
  }, [cards, shown, stage.id, focusNext])
  const list = useRef<HTMLUListElement>(null)
  function showMore(event: MouseEvent) {
    // Now, because the new cards must be there to get the focus.
    flushSync(() => setShown(shown + CARDS_SHOWN))
    ignoreDoubleClick(event, [...(list.current?.children ?? [])].slice(shown))
    // The button has gone, and the focus with it.
    if (cards.length <= shown + CARDS_SHOWN) {
      const name = list.current?.children[shown]?.querySelector('a')
      if (name) focusName(name)
    }
  }
  const headingId = `stage-${stage.id}`
  const hint = stageHint(stage, canMove)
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
        <StageDot kind={stage.kind} position={stage.position} />
        <h2
          id={headingId}
          title={stage.name}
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
        {canEdit && (
          <Link
            from="/dashboard/jobs/$jobId/applicants"
            to="/dashboard/jobs/$jobId/stages"
            search={{ stage: stage.id }}
            aria-label={`Edit ${stage.name}`}
            className="-mr-2 -ml-1 flex min-h-11 min-w-11 items-center justify-center rounded-lg font-semibold text-link -outline-offset-3 hover:text-primary"
          >
            Edit
          </Link>
        )}
      </div>
      {cards.length === 0 ? (
        hint && (
          <p className="mx-2 my-1 text-[15px] leading-[1.4] text-muted-foreground">
            {hint}
          </p>
        )
      ) : (
        <ul ref={list} className="grid grid-cols-1 gap-2">
          {cards.slice(0, shown).map(children)}
        </ul>
      )}
      {cards.length > shown && (
        <Button variant="ghost" size="sm" className="w-full" onClick={showMore}>
          Show more
        </Button>
      )}
    </section>
  )
}

function CardItem({
  card,
  steps,
  canMove,
  targets,
  next,
  focusNext,
  focusMenu,
  onDrag,
  onChange,
}: {
  card: BoardCard
  /** Everyone on the board, to step through on the application's page. */
  steps: string[]
  canMove: boolean
  targets: (Stage & { position: number })[]
  /** The stage after this card's one. */
  next?: string
  focusNext: StageChanges['focusNext']
  focusMenu: StageChanges['focusMenu']
  onDrag: (card: BoardCard | undefined) => void
  onChange: (to: Target) => void
}) {
  const timeZone = useTimeZone()
  const hasButtons = canMove || card.canTag
  const menu = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (focusNext.current?.id !== card.id) return
    focusNext.current = undefined
    // Someone can have gone on to another control.
    if (menu.current && document.activeElement === document.body) {
      focusMenu(menu.current)
    }
  }, [card.id, focusNext])

  return (
    <li
      draggable={canMove}
      // Selected text can be dragged on any card.
      onDragStart={
        canMove
          ? (event) => {
              event.dataTransfer.effectAllowed = 'move'
              // Firefox starts dragging only when there is data.
              event.dataTransfer.setData('text/plain', card.fullName)
              onDrag(card)
            }
          : undefined
      }
      onDragEnd={() => onDrag(undefined)}
      // The margin leaves room for the focus ring when the board scrolls to it.
      className={`flex min-h-[60px] scroll-m-2 flex-wrap items-center rounded-xl border border-sidebar-border bg-background py-1.5 pl-[11px] ${canMove ? 'cursor-grab active:cursor-grabbing' : ''} ${hasButtons ? 'pr-0.5' : 'pr-[11px]'}`}
    >
      <div
        // Without the buttons, all of the line, so that the interview wraps.
        className={`flex min-w-0 flex-col gap-px ${hasButtons ? 'flex-1' : 'basis-full'}`}
      >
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
          title={formatDate(card.appliedAt, timeZone)}
          className="text-sm text-muted-foreground"
        >
          {appliedAgo(card, timeZone)}
        </span>
        {card.hasNewEmail && <Badge className="my-0.5">New email</Badge>}
      </div>
      {card.tags.length > 0 && (
        <div className="order-last min-w-0 basis-full py-0.5 pr-2.5">
          <TagList tags={card.tags} max={3} />
        </div>
      )}
      {card.interview && <NextInterview {...card.interview} />}
      {hasButtons && (
        // One above the other, no higher than the card is without them. A finger
        // gets more room.
        <div className="-my-1.5 flex flex-col [&_button]:h-7.5 pointer-coarse:[&_button]:h-11">
          {/* The way to move a card with a keyboard or on a phone. */}
          {canMove && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={menu}
                  id={stageMenuId(card.id)}
                  variant="ghost"
                  size="icon"
                  className="text-link hover:bg-tint-strong"
                  aria-label={`Move ${card.fullName} to another stage`}
                >
                  <NextIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                collisionPadding={8}
                // The button's own id replaces the one the menu would look for.
                aria-labelledby={stageMenuId(card.id)}
                className="max-w-[min(24rem,var(--radix-dropdown-menu-content-available-width))]"
              >
                <DropdownMenuLabel className="px-3 pt-2 pb-1 font-normal text-muted-foreground">
                  Move to
                </DropdownMenuLabel>
                {targets.map((stage) => (
                  <DropdownMenuItem
                    key={stage.id}
                    className={`gap-2.5 focus:bg-tint-strong ${stage.id === next ? 'bg-tint' : ''}`}
                    onSelect={() => onChange(stage)}
                  >
                    <StageDot kind={stage.kind} position={stage.position} />
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      {stage.name}
                    </span>
                    {stage.id === next && (
                      <span className="text-sm text-link">Next</span>
                    )}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator className="mx-0 my-1.5 bg-sidebar-border" />
                <DropdownMenuItem
                  variant="destructive"
                  className="font-semibold"
                  onSelect={() => onChange('reject')}
                >
                  Reject
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {card.canTag && (
            <TagPicker
              candidateId={card.candidateId}
              name={card.fullName}
              tags={card.tags}
            />
          )}
        </div>
      )}
    </li>
  )
}

/** Under the name and the button, on a line wide enough for every day. So the
 * card keeps its height when the browser fills in the day. An answer makes the
 * line longer, so it is smaller then, and the icon goes where it has no room. */
function NextInterview({
  startsAt,
  locationType,
  locationOrLink,
  candidateRsvp,
}: NonNullable<BoardCard['interview']>) {
  const hydrated = useHydrated()
  const day = (at: Date) => dayIn(at, viewerTimeZone())
  const hasAnswer = candidateRsvp !== 'pending'
  return (
    <span
      title={hydrated ? formatLocal(startsAt) : undefined}
      className={`order-last flex basis-full items-center gap-1 ${hasAnswer ? 'h-5.5 flex-wrap overflow-y-clip text-xs leading-5 tracking-tight whitespace-nowrap' : 'pb-0.5 text-sm'}`}
    >
      Interview
      {hydrated && ` ${describeDay(day(startsAt), day(new Date())).brief}`}
      {hasAnswer && `, ${candidateRsvp}`}
      {locationType === 'video' && isLink(locationOrLink) && (
        <VideoIcon
          role="img"
          aria-hidden={undefined}
          aria-label="Video call"
          className="size-4"
        />
      )}
    </span>
  )
}
