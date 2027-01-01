import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { useHydrated } from '@tanstack/react-router'
import { cn } from 'cn'
import { Check, Tag as TagIcon } from 'lucide-react'
import { Popover } from 'radix-ui'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactElement, ReactNode } from 'react'
import { toast } from 'sonner'
import { useClickBeside } from '#/components/click-beside.ts'
import { errorMessage } from '#/components/form.tsx'
import { PlusIcon } from '#/components/icons.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { isArchived, tagNameSchema } from '#/lib/application.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import {
  showTags,
  tagCandidates,
  tagsQuery,
  untagCandidate,
} from '#/lib/functions/tags.ts'
import type { Tag } from '#/lib/functions/tags.ts'

/** Before the name, in place of an id, for a tag that is not saved yet. */
const NEW = 'new '
const isNew = ({ id }: Tag) => id.startsWith(NEW)

/** What to send for a tag that someone chose. */
export const choiceOf = (tag: Tag) =>
  isNew(tag) ? { name: tag.name } : { id: tag.id }

/** Someone's tags. In a list only the first ones, each on one line. */
export function TagList({ tags, max }: { tags: Tag[]; max?: number }) {
  if (tags.length === 0) return null
  const hidden = max === undefined ? [] : tags.slice(max)
  return (
    <ul
      aria-label="Tags"
      className="flex min-w-0 flex-wrap items-center gap-1 text-sm"
    >
      {tags.slice(0, max).map(({ id, name }) => (
        <li
          key={id}
          title={max ? name : undefined}
          className={cn(
            'rounded-xl border border-input bg-background px-2 py-px',
            // A long one makes no column wider.
            max ? 'max-w-48 truncate' : 'max-w-full wrap-anywhere',
          )}
        >
          {name}
        </li>
      ))}
      {hidden.length > 0 && (
        <li className="px-1 text-muted-foreground">
          <span aria-hidden>+{hidden.length}</span>
          <span className="sr-only">
            {hidden.map(({ name }) => name).join(', ')}
          </span>
        </li>
      )}
    </ul>
  )
}

/** The tags at the top of a person's page, and the button to change them. */
export function PersonTags({
  canTag,
  children,
  ...person
}: {
  candidateId: string
  name: string
  tags: Tag[]
  canTag: boolean
  /** Other buttons. */
  children: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-start gap-x-1 gap-y-1.5 not-has-[button,li]:hidden">
      {/* First, so that the open list stays where it is. */}
      <div className="-my-1.5 -ml-3.5 flex max-w-[calc(100%+0.875rem)] shrink-0 flex-wrap empty:hidden">
        {canTag && <TagPicker {...person} withText />}
        {children}
      </div>
      {/* On a line of their own when there is little room beside the buttons. */}
      {person.tags.length > 0 && (
        <div className="min-w-0 flex-1 basis-64 pt-[3px] max-sm:basis-full">
          <TagList tags={person.tags} />
        </div>
      )}
    </div>
  )
}

/** Where the highest list has room, or else the most of it. Chosen once: the
 * list is held to the room that it gets, so it would stay squeezed below when it
 * grows, after loading or an emptied search. */
function sideOf(button: HTMLElement) {
  const { top, bottom } = button.getBoundingClientRect()
  const below = window.innerHeight - bottom
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
  // With the space around the list.
  return below >= 24.5 * rem + 12 || below >= top ? 'bottom' : 'top'
}

/** Ends a list that has more than it shows in the middle of a tag, which shows
 * that there is more. */
function endInRow(list: HTMLElement) {
  const { scrollTop } = list
  list.style.maxHeight = ''
  const room = list.clientHeight
  if (list.scrollHeight > room) {
    let top = 0
    let end = 0
    for (const row of list.children) {
      const line = parseFloat(getComputedStyle(row).lineHeight)
      const middle = top + row.clientHeight / 2
      // Between two lines, the name above would look whole.
      const off = Math.floor(row.clientHeight / line) % 2 ? 0 : line / 2
      for (const at of [middle - off, middle + off]) if (at <= room) end = at
      top += row.clientHeight
    }
    if (end) list.style.maxHeight = `${end}px`
  }
  list.scrollTop = scrollTop
}

/** A button that opens the list of tags, with a search. */
export function TagPopover({
  label,
  button,
  open,
  onOpenChange,
  ...search
}: {
  label: string
  button: ReactElement
  open: boolean
  onOpenChange: (open: boolean) => void
} & Pick<Parameters<typeof TagSearch>[0], 'has' | 'onChoose'>) {
  const trigger = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [side, setSide] = useState<'top' | 'bottom'>('bottom')
  useClickBeside({
    open,
    isInside: (target) => box.current?.contains(target) ?? false,
    onClose: () => onOpenChange(false),
  })
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next && trigger.current) setSide(sideOf(trigger.current))
        onOpenChange(next)
      }}
    >
      <Popover.Trigger ref={trigger} asChild>
        {button}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          ref={box}
          aria-label={label}
          side={side}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="z-1000000000 flex max-h-[min(24.5rem,var(--radix-popover-content-available-height))] w-[min(20rem,calc(100vw-1rem))] flex-col rounded-[14px] border border-input bg-popover text-popover-foreground shadow-[0_8px_24px_rgb(20_50_90/0.18)]"
          // React also tells the card that the button is on, which would think
          // that it is dragged when text in the search is.
          onDragStart={(event) => event.stopPropagation()}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            // Someone can be in another field by now. The button was in view
            // when the list opened.
            if (document.activeElement === document.body) {
              trigger.current?.focus({ preventScroll: true })
            }
          }}
        >
          <TagSearch label={label} {...search} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function TagSearch({
  label,
  has,
  onChoose,
}: {
  label: string
  /** What the person has. Missing when the choice is for several people. */
  has?: Tag[]
  /** Fails when the choice could not be saved. */
  onChoose: (tag: Tag) => Promise<unknown>
}) {
  const listId = useId()
  const errorId = useId()
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [typed, setTyped] = useState('')
  const [activeId, setActiveId] = useState('')
  const [error, setError] = useState('')
  const { data, isError, refetch } = useQuery(tagsQuery)
  /** Someone pressed Enter before the list was there. */
  const [waits, setWaits] = useState(false)

  const isTheirs = (tag: Tag) => has?.some(({ id }) => id === tag.id) ?? false
  const name = typed.trim()
  const search = name.toLowerCase()
  const isExact = (tag: Tag) => tag.name.toLowerCase() === search
  const items: Tag[] = data
    ? [
        ...data.filter((tag) => !tag.archived || isTheirs(tag)),
        // One that was added just now.
        ...(has ?? []).filter((tag) => !data.some(({ id }) => id === tag.id)),
      ]
    : []
  const exact = items.filter(isExact)
  const choices = search
    ? [
        ...exact,
        ...items.filter(
          (tag) => !isExact(tag) && tag.name.toLowerCase().includes(search),
        ),
      ]
    : items
  const adds = data !== undefined && search !== '' && exact.length === 0
  if (adds) choices.push({ id: NEW + name, name })
  // Without a search, nothing is marked until someone goes to it.
  const active =
    choices.find(({ id }) => id === activeId) ??
    (search ? choices[0] : undefined)
  const optionId = (id: string) =>
    `${listId}-${choices.findIndex((tag) => tag.id === id)}`

  useEffect(() => {
    if (!waits || !data) return
    setWaits(false)
    if (active) void choose(active)
  }, [waits, data])
  useLayoutEffect(() => {
    const box = list.current
    const popper = box?.closest('[data-radix-popper-content-wrapper]')
    if (!box || !popper) return
    endInRow(box)
    // Its style says how much room there is, which changes with the window.
    const room = new MutationObserver(() => endInRow(box))
    room.observe(popper, { attributeFilter: ['style'] })
    return () => room.disconnect()
  }, [typed, data, has, error])
  // Other matches start at the top again.
  useEffect(() => {
    list.current?.scrollTo(0, 0)
  }, [search])

  async function choose(tag: Tag) {
    setError('')
    if (isNew(tag)) {
      // It is being saved.
      if (isTheirs(tag)) return
      const archived = data?.find((other) => other.archived && isExact(other))
      const problem =
        tagNameSchema.safeParse(tag.name).error?.issues[0]?.message ??
        (archived && isArchived('tag', archived.name))
      if (problem) return setError(problem)
    }
    try {
      await onChoose(tag)
      if (isNew(tag)) setTyped((now) => (now.trim() === tag.name ? '' : now))
    } catch (problem) {
      // Here, or on the page once this has closed.
      if (field.current) setError(errorMessage(problem))
      else failed = toast.error(errorMessage(problem))
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      // A held key would add and remove the tag in turn.
      if (event.repeat) return event.preventDefault()
      if (active) void choose(active)
      else if (!data && search) setWaits(true)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (choices.length > 0) {
        const down = event.key === 'ArrowDown'
        const from = active ? choices.indexOf(active) : down ? -1 : 0
        const { id } = choices.at((from + (down ? 1 : -1)) % choices.length)!
        setActiveId(id)
        document
          .getElementById(optionId(id))
          ?.scrollIntoView({ block: 'nearest' })
      }
    } else return
    event.preventDefault()
  }

  return (
    <>
      <div className="grid gap-1.5 p-1.5">
        <Input
          ref={field}
          role="combobox"
          aria-label="Search or add a tag"
          aria-autocomplete="list"
          aria-expanded={choices.length > 0}
          aria-controls={choices.length > 0 ? listId : undefined}
          aria-activedescendant={active ? optionId(active.id) : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          placeholder="Search or add a tag"
          autoComplete="off"
          spellCheck={false}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value)
            setActiveId('')
            setError('')
            setWaits(false)
          }}
          onKeyDown={onKeyDown}
        />
        <p
          id={errorId}
          role="alert"
          className="px-1.5 text-[15px] leading-[1.45] font-semibold wrap-anywhere text-destructive empty:hidden"
        >
          {error}
        </p>
        <span role="status" className="sr-only">
          {data
            ? `${choices.length} ${choices.length === 1 ? 'choice' : 'choices'}`
            : !isError && 'Loading…'}
        </span>
      </div>
      {!data ? (
        isError ? (
          <div
            role="alert"
            className="grid justify-items-start gap-2 px-3 pb-3"
          >
            <p>The tags could not be loaded.</p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                // The button goes away.
                field.current?.focus()
                void refetch()
              }}
            >
              Try again
            </Button>
          </div>
        ) : (
          <p aria-hidden className="px-3 pb-3 text-muted-foreground">
            Loading…
          </p>
        )
      ) : choices.length === 0 ? (
        <p className="px-3 pb-3 text-muted-foreground">
          No tags yet. Type a name to add one.
        </p>
      ) : (
        <div
          ref={list}
          id={listId}
          role="listbox"
          aria-label={label}
          aria-multiselectable={has ? true : undefined}
          className="min-h-0 overflow-y-auto p-1.5 pt-0"
          // The focus stays in the field, so typing goes on there.
          onMouseDown={(event) => event.preventDefault()}
        >
          {choices.map((tag) => (
            <div
              key={tag.id}
              id={optionId(tag.id)}
              role="option"
              aria-selected={isTheirs(tag)}
              data-active={tag === active || undefined}
              className="flex min-h-11 cursor-default items-center gap-2 rounded-[10px] px-3 py-1.5 text-base select-none data-active:bg-accent data-active:outline-marked data-active:text-accent-foreground"
              onMouseMove={() => setActiveId(tag.id)}
              onClick={() => void choose(tag)}
            >
              {isNew(tag) && !isTheirs(tag) && <PlusIcon />}
              <span className="min-w-0 flex-1 wrap-anywhere">
                {isNew(tag) && !isTheirs(tag) ? `Add "${tag.name}"` : tag.name}
              </span>
              {isTheirs(tag) && (
                <Check aria-hidden className="size-4 shrink-0" />
              )}
            </div>
          ))}
        </div>
      )}
    </>
  )
}

const mutationKey = ['tag-candidate']
/** The last message that a change was not saved. Not undefined, which would
 * dismiss all messages. */
let failed: string | number = ''
/** Of the one picker that is open, wherever it is. The lists load again when it
 * closes, or a row could go away under it. */
const picker = { isOpen: false, changed: false }
/** Of each tag of a person that is being changed: whether it is saved that they
 * have it, and how many changes are on their way. */
const changing = new Map<string, { saved: boolean; count: number }>()

/** Loads again what shows tags. `saving` is how many changes may be on their way:
 * the last one that ends does this. */
function reload(queryClient: QueryClient, saving: 0 | 1) {
  if (!picker.changed || picker.isOpen) return
  if (queryClient.isMutating({ mutationKey }) > saving) return
  picker.changed = false
  // A page that is still loading can have asked before the change. Asking again
  // now would not stop that answer.
  for (const { promise, queryKey } of queryClient
    .getQueryCache()
    .findAll({ queryKey: jobsKey, fetchStatus: 'fetching' })
    .filter(({ state }) => state.data === undefined)) {
    void promise
      ?.catch(() => {})
      .then(() => queryClient.invalidateQueries({ queryKey, exact: true }))
  }
  void queryClient.invalidateQueries({ queryKey: jobsKey })
}

/** Adds and removes the tags of one person. Each choice is saved at once. */
export function TagPicker({
  candidateId,
  name,
  tags,
  withText,
  className,
  onClose,
}: {
  candidateId: string
  name: string
  tags: Tag[]
  /** Shows "Tags" beside the icon. */
  withText?: boolean
  className?: string
  onClose?: () => void
}) {
  const queryClient = useQueryClient()
  const hydrated = useHydrated()
  const [open, setOpen] = useState(false)
  const label = `Tags of ${name}`

  const show = (tag: Tag, on: boolean) => {
    const list = queryClient.getQueryData(tagsQuery.queryKey) ?? []
    /** A new one is the last of those that are not archived. */
    const place = ({ id }: Tag) => {
      const at = list.findIndex((other) => other.id === id)
      return at < 0 ? list.filter((other) => !other.archived).length - 0.5 : at
    }
    showTags(queryClient, candidateId, (now) => {
      const others = now.filter(({ id }) => id !== tag.id)
      return on ? [...others, tag].sort((a, b) => place(a) - place(b)) : others
    })
  }
  const { mutateAsync } = useMutation({
    mutationKey,
    // One after the other, so the last choice is also the last one saved.
    scope: { id: 'tag-candidate' },
    // Fails without a connection, instead of waiting for one.
    networkMode: 'always',
    mutationFn: async ({ tag, on }: { tag: Tag; on: boolean }) => {
      if (on) {
        return tagCandidates({
          data: { candidateIds: [candidateId], tag: choiceOf(tag) },
        })
      }
      await untagCandidate({ data: { candidateId, tagId: tag.id } })
      return tag
    },
    onMutate: async ({ tag, on }) => {
      const key = candidateId + tag.id
      const change = changing.get(key) ?? { saved: !on, count: 0 }
      change.count++
      changing.set(key, change)
      picker.changed = true
      toast.dismiss(failed)
      // Only what is on the screen: a page that is loading would fail.
      await queryClient.cancelQueries({
        queryKey: jobsKey,
        type: 'active',
        predicate: ({ state }) => state.data !== undefined,
      })
      show(tag, on)
      return change
    },
    onSuccess: ({ id, name: saved }, { tag, on }, change) => {
      change.saved = on
      if (isNew(tag)) {
        show(tag, false)
        void queryClient.invalidateQueries({ queryKey: tagsQuery.queryKey })
      } else if (queryClient.isMutating({ mutationKey }) > 1) {
        // The next one can be about the same tag.
        return
      }
      // Again, over an answer from before it was saved.
      show({ id, name: saved }, on)
    },
    onError: (_error, { tag }, change) => {
      // Otherwise what they pressed last shows, until that is saved or not.
      if (change?.count === 1) show(tag, change.saved)
    },
    onSettled: (_saved, _error, { tag }, change) => {
      if (change && --change.count === 0) changing.delete(candidateId + tag.id)
      reload(queryClient, 1)
    },
  })

  const isOpen = useRef(false)
  const change = (next: boolean) => {
    if (next === isOpen.current) return
    isOpen.current = next
    picker.isOpen = next
    setOpen(next)
    if (next) return
    reload(queryClient, 0)
    onClose?.()
  }
  // It goes away with the page, or with the right to change the tags.
  const box = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const button = box.current?.querySelector('button')
    return () => {
      const near =
        button?.closest('tr, li')?.querySelector('a') ??
        document.querySelector('h1')
      const hadFocus = isOpen.current || document.activeElement === button
      if (isOpen.current) {
        isOpen.current = false
        picker.isOpen = false
        reload(queryClient, 0)
      }
      if (!hadFocus) return
      queueMicrotask(() => {
        if (!near || document.activeElement !== document.body) return
        if (near.matches('h1')) near.tabIndex = -1
        near.focus({ preventScroll: true })
      })
    }
  }, [queryClient])

  return (
    <span ref={box} className={cn('shrink-0', className)}>
      <TagPopover
        label={label}
        open={open}
        onOpenChange={change}
        has={tags}
        onChoose={(tag) =>
          mutateAsync({ tag, on: !tags.some(({ id }) => id === tag.id) })
        }
        button={
          <Button
            variant="ghost"
            size={withText ? 'sm' : 'icon'}
            // Before the page is ready, a click would go through to a link that
            // covers the row.
            className="text-link hover:bg-tint-strong disabled:pointer-events-auto disabled:hover:bg-transparent"
            aria-label={label}
            disabled={!hydrated}
          >
            <TagIcon aria-hidden />
            {withText && 'Tags'}
          </Button>
        }
      />
    </span>
  )
}
