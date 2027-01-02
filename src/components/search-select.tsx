import { Check, ChevronDown } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useEffect, useId, useRef, useState } from 'react'
import type { ComponentProps, KeyboardEvent } from 'react'
import { useClickBeside } from '#/components/click-beside.ts'
import { PlusIcon } from '#/components/icons.tsx'
import { Input } from '#/components/ui/input.tsx'

type Item = { id: string; name: string }

/** In place of an id, for the choice that adds what is typed. */
const ADD = 'add'

/** Whether something is part of the messages that float over the page. */
const isMessage = (target: EventTarget | null) =>
  target instanceof Element && target.closest('[data-sonner-toaster]') !== null

/**
 * A menu that is searched by typing in it. What is typed is never a choice by
 * itself. The first choice is none of the items.
 */
export function SearchSelect({
  name: fieldName,
  items,
  missing,
  noun,
  none,
  chosen = { id: '', name: none },
  onChoose,
  onAdd,
  ...input
}: Pick<
  ComponentProps<'input'>,
  'id' | 'ref' | 'aria-invalid' | 'aria-describedby'
> & {
  name: string
  /** Undefined until the list is there. */
  items?: Item[]
  /** Says why the list is not there. */
  missing?: string
  /** What one of them is called, such as "reason". */
  noun: string
  none: string
  chosen?: Item
  /** Gets an empty id for none of them. */
  onChoose: (id: string) => void
  /** Offers to add what is typed when no item has that name. */
  onAdd?: (name: string) => void
}) {
  const listId = useId()
  const list = useRef<HTMLDivElement>(null)
  const anchor = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  // Undefined until something is typed. The field then shows the choice.
  const [typed, setTyped] = useState<string>()
  const [activeId, setActiveId] = useState('')

  const name = typed?.trim() ?? ''
  const search = name.toLowerCase()
  const all = [{ id: '', name: none }, ...(items ?? [])]
  const exact = all.filter((item) => item.name.toLowerCase() === search)
  const matches = search
    ? [
        ...exact,
        ...(items ?? []).filter(
          (item) =>
            !exact.includes(item) && item.name.toLowerCase().includes(search),
        ),
      ]
    : all
  if (onAdd && search && exact.length === 0) {
    matches.push({ id: ADD, name: `Add "${name}"` })
  }
  // The list can change while it is open.
  // Without a search, nothing is marked when the choice is not in it: Enter would
  // replace what nobody can see.
  const active =
    matches.find((item) => item.id === activeId) ??
    (search ? matches[0] : undefined)
  const expanded = open && matches.length > 0
  const noMatch = missing ?? `No ${noun}s match "${name}"`

  const optionId = (id: string) => `${listId}-${id}`
  const scrollTo = (id = '') =>
    document.getElementById(optionId(id))?.scrollIntoView({ block: 'nearest' })

  function show() {
    setActiveId(chosen.id)
    setOpen(true)
  }
  function close() {
    setOpen(false)
    setTyped(undefined)
  }
  function choose(id: string) {
    if (id === ADD) onAdd?.(name)
    else onChoose(id)
    close()
  }

  useClickBeside({
    open,
    isInside: (target) =>
      isMessage(target) ||
      [anchor, list].some(({ current }) => current?.contains(target)),
    onClose: close,
  })

  // Other matches start at the top again.
  useEffect(() => {
    list.current?.scrollTo(0, 0)
  }, [search])
  // The name is there again, or a new one, and typing replaces it.
  useEffect(() => {
    const field = document.activeElement
    if (
      !open &&
      field instanceof HTMLInputElement &&
      anchor.current?.contains(field)
    )
      field.select()
  }, [open, chosen.name])

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      // Never submits the form, also not right after choosing.
      if (!open) show()
      else if (active) choose(active.id)
      else if (!search) close()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!open) show()
      else if (matches.length > 0) {
        const down = event.key === 'ArrowDown'
        const from = active ? matches.indexOf(active) : down ? -1 : 0
        const { id } = matches.at((from + (down ? 1 : -1)) % matches.length)!
        setActiveId(id)
        scrollTo(id)
      }
    } else return
    event.preventDefault()
  }

  return (
    <Popover.Root open={open} onOpenChange={close}>
      <input type="hidden" name={fieldName} value={chosen.id} />
      <Popover.Anchor asChild>
        <div
          ref={anchor}
          data-unsaved={typed === undefined ? undefined : ''}
          className="relative"
        >
          <Input
            {...input}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={expanded}
            aria-controls={expanded ? listId : undefined}
            aria-activedescendant={
              expanded && active ? optionId(active.id) : undefined
            }
            autoComplete="off"
            spellCheck={false}
            className="pr-10 text-ellipsis"
            value={typed ?? chosen.name}
            onChange={(event) => {
              setTyped(event.target.value)
              setActiveId('')
              setOpen(true)
            }}
            onFocus={(event) => {
              // Back from a message, the cursor stays in what is typed.
              if (typed === undefined) event.target.select()
            }}
            onMouseDown={(event) => {
              if (search) return
              // Otherwise the browser puts the cursor there after the click,
              // and typing adds to the name instead of replacing it.
              event.preventDefault()
              event.currentTarget.focus()
            }}
            onClick={(event) => {
              // Only moves the cursor in what is typed.
              if (search) return
              event.currentTarget.select()
              if (open) close()
              else show()
            }}
            onKeyDown={onKeyDown}
            onBlur={({ target, relatedTarget }) => {
              // A dialog takes the focus back from a message at once.
              if (
                isMessage(relatedTarget) &&
                target.closest('[data-slot=dialog-content]')
              )
                return
              close()
            }}
          />
          <ChevronDown
            aria-hidden
            className="pointer-events-none absolute top-4 right-3.5 size-4"
          />
          <span role="status" className="sr-only">
            {open &&
              (matches.length === 0
                ? noMatch
                : `${matches.length} ${matches.length === 1 ? 'choice' : 'choices'}`)}
          </span>
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          ref={list}
          role={matches.length > 0 ? 'listbox' : undefined}
          id={listId}
          aria-label={matches.length > 0 ? `List of ${noun}s` : undefined}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          // Rounded to end halfway a row, which shows that there is more.
          className="z-1000000000 max-h-[calc(round(down,min(21.0625rem,var(--radix-popover-content-available-height,21.0625rem))-1.8125rem,2.75rem)+1.8125rem)] w-(--radix-popover-trigger-width) overflow-y-auto rounded-[14px] border border-input bg-popover p-1.5 text-popover-foreground shadow-[0_8px_24px_rgb(20_50_90/0.18)]"
          // The focus stays in the field, so typing goes on there.
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            // Once the list has the height that fits on the screen.
            requestAnimationFrame(() => scrollTo(active?.id))
          }}
          onMouseDown={(event) => event.preventDefault()}
          // Such as to move the cursor in what is typed.
          onInteractOutside={(event) => {
            if (
              isMessage(event.target) ||
              (event.target instanceof Node &&
                anchor.current?.contains(event.target))
            )
              event.preventDefault()
          }}
        >
          {matches.length === 0 ? (
            // The status in the field says it to screen readers.
            <p aria-hidden className="px-3 py-2.5 wrap-anywhere">
              {noMatch}
            </p>
          ) : (
            matches.map((item) => (
              <div
                key={item.id}
                id={optionId(item.id)}
                role="option"
                aria-selected={item.id === chosen.id}
                data-active={item === active || undefined}
                className="flex min-h-11 cursor-default items-center justify-between gap-2 rounded-[10px] px-3 py-1.5 text-base select-none data-active:bg-accent data-active:outline-marked data-active:text-accent-foreground"
                onMouseMove={() => setActiveId(item.id)}
                onClick={() => choose(item.id)}
              >
                {item.id === ADD && <PlusIcon />}
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {item.name}
                </span>
                {item.id === chosen.id && (
                  <Check aria-hidden className="size-4 shrink-0" />
                )}
              </div>
            ))
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
