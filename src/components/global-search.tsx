import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { Link, useHydrated, useRouter } from '@tanstack/react-router'
import { cn } from 'cn'
import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import { FormError, errorMessage } from '#/components/form.tsx'
import { SearchIcon } from '#/components/icons.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Dialog, DialogContent, DialogTitle } from '#/components/ui/dialog.tsx'
import { MAX_SEARCH, searchQuery } from '#/lib/functions/search.ts'
import { viewerQuery } from '#/lib/functions/session.ts'
import { jobStatuses } from '#/lib/jobs.ts'
import { findSettings } from '#/lib/settings-pages.ts'

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform)

/** ⌘K on a Mac, where Ctrl+K deletes to the end of the line. */
const isShortcut = (event: KeyboardEvent) =>
  // Filling in a password sends keys without a name.
  /^k$/i.test(event.key) &&
  !event.altKey &&
  !event.shiftKey &&
  (isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)

/** One that fades out is closed already. */
const hasOpenLayer = () =>
  document.querySelector(
    ':is([role=dialog], [role=alertdialog], [role=menu], [role=listbox]):not([data-state=closed])',
  ) !== null

/** The button in the sidebar, the shortcut, and the dialog that they open. */
export function GlobalSearch() {
  const hydrated = useHydrated()
  const { history } = useRouter()
  const [open, setOpen] = useState(false)
  const [closedWithKey, setClosedWithKey] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const from = useRef<Element>(null)

  function show() {
    from.current = document.activeElement
    setClosedWithKey(false)
    setOpen(true)
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!isShortcut(event)) return
      event.preventDefault()
      if (event.repeat) return
      if (open) {
        setClosedWithKey(true)
        setOpen(false)
      } else if (!hasOpenLayer()) show()
    }
    // First, before a text editor gets it.
    document.addEventListener('keydown', onKeyDown, { capture: true })
    return () =>
      document.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [open])

  // Not for an address that the page changes by itself, as a list does a moment
  // after someone types in its own search field.
  useEffect(
    () =>
      history.subscribe(({ action }) => {
        if (action.type === 'PUSH' || action.type === 'REPLACE') return
        // It goes away with the page, so the focus goes to the button.
        from.current = null
        setOpen(false)
      }),
    [history],
  )

  return (
    <>
      <button
        ref={button}
        type="button"
        disabled={!hydrated}
        aria-haspopup="dialog"
        aria-keyshortcuts={
          hydrated ? (isMac() ? 'Meta+K' : 'Control+K') : undefined
        }
        className="flex h-11 shrink-0 items-center gap-3 rounded-full px-3.5 font-semibold hover:bg-tint-strong/60 disabled:pointer-events-none disabled:opacity-50 max-md:w-11 max-md:justify-center max-md:px-0"
        onClick={show}
      >
        <SearchIcon className="size-5" />
        <span className="max-md:sr-only">Search</span>
        {/* Only the browser knows which one. */}
        {hydrated && (
          <kbd
            aria-hidden
            className="ml-auto font-sans text-sm font-medium text-muted-foreground max-md:hidden"
          >
            {isMac() ? '⌘K' : 'Ctrl+K'}
          </kbd>
        )}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          aria-describedby={undefined}
          // At the top and always as high, so that nothing moves while typing. On
          // a phone, above the keyboard. Gone at once when it closes: what is
          // typed after that belongs to the page.
          className="top-[8svh] flex h-[min(34rem,84svh)] translate-y-0 flex-col p-4.5 data-[state=closed]:animate-none! max-sm:top-3 max-sm:h-[60svh] sm:max-w-[560px]"
          // The dark part fades out after that. It then only takes the rest of a
          // double click, and not the first click after a key.
          overlayClassName={closedWithKey ? 'pointer-events-none!' : undefined}
          onEscapeKeyDown={() => setClosedWithKey(true)}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const back =
              from.current instanceof HTMLElement &&
              from.current !== document.body &&
              from.current.isConnected
                ? from.current
                : button.current
            back?.focus({ preventScroll: true })
          }}
        >
          <DialogTitle className="sr-only">Search</DialogTitle>
          <SearchPanel onOpen={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  )
}

function SearchPanel({ onOpen }: { onOpen: () => void }) {
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  const listId = useId()
  const field = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [markedId, setMarkedId] = useState('')
  const q = text.trim()
  const { data, error, isFetching, refetch } = useQuery({
    ...searchQuery(q),
    enabled: q !== '',
  })

  // All groups appear together, also the one that is not waited for.
  const done = q !== '' && !isFetching
  const candidates = done && data ? data.candidates : none
  const jobs = done && data ? data.jobs : none
  const settings = done ? findSettings(viewer, q) : []
  const ids = [
    ...candidates.rows.map(({ id }) => id),
    ...jobs.rows.map(({ id }) => id),
    ...settings.map(({ to }) => to),
  ]
  const marked = ids.find((id) => id === markedId) ?? ids[0]
  const optionId = (id: string) => `${listId}-${id}`

  function onKeyDown(event: ReactKeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      if (marked) document.getElementById(optionId(marked))?.click()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!marked) return
      const by = event.key === 'ArrowDown' ? 1 : -1
      const next = ids.at((ids.indexOf(marked) + by) % ids.length)!
      setMarkedId(next)
      document
        .getElementById(optionId(next))
        ?.scrollIntoView({ block: 'nearest' })
    } else return
    event.preventDefault()
  }

  const option = (id: string) => ({
    id: optionId(id),
    role: 'option',
    'aria-selected': id === marked,
    // The focus stays in the field.
    tabIndex: -1,
    className:
      'flex min-h-11 scroll-mt-11 items-center justify-between gap-3 rounded-[10px] px-3 py-1.5 aria-selected:bg-accent aria-selected:outline-marked',
    onMouseMove: () => setMarkedId(id),
    onClick: onOpen,
  })

  return (
    <>
      <label className="mr-13 flex h-12 shrink-0 items-center gap-2.5 rounded-full border border-input bg-background px-4 text-muted-foreground focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-ring">
        <SearchIcon className="size-[18px] shrink-0" />
        <input
          ref={field}
          role="combobox"
          aria-label="Search"
          aria-autocomplete="list"
          aria-expanded={ids.length > 0}
          aria-controls={ids.length > 0 ? listId : undefined}
          aria-activedescendant={marked && optionId(marked)}
          placeholder="Search"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="go"
          maxLength={MAX_SEARCH}
          className="min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground"
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            setMarkedId('')
          }}
          onKeyDown={onKeyDown}
        />
      </label>
      <div className="grid justify-items-start gap-3 px-3 pt-1.5">
        <p
          role="status"
          className={cn(
            'wrap-anywhere text-muted-foreground',
            (ids.length > 0 || error) && 'sr-only',
          )}
        >
          {q === ''
            ? 'Find candidates, jobs and settings.'
            : !done
              ? ''
              : ids.length > 0
                ? `${ids.length} ${ids.length === 1 ? 'result' : 'results'}${candidates.more || jobs.more ? `. ${MORE}` : ''}`
                : error
                  ? ''
                  : `Nothing matches "${q}".`}
        </p>
        {q !== '' && !done && (
          <p
            // Starts again with each text.
            key={q}
            aria-hidden
            className="animate-in fill-mode-both text-muted-foreground delay-500 fade-in-0"
          >
            Searching…
          </p>
        )}
        {done && error && (
          <>
            <FormError>{errorMessage(error)}</FormError>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                // This button goes away.
                field.current?.focus()
                void refetch()
              }}
            >
              Try again
            </Button>
          </>
        )}
      </div>
      {ids.length > 0 && (
        <div
          id={listId}
          role="listbox"
          aria-label="Results"
          className="min-h-0 flex-1 scroll-edges overflow-y-auto"
          onMouseDown={(event) => event.preventDefault()}
        >
          <Group heading="Candidates" {...candidates}>
            {({ id, fullName, email, jobTitle }) => (
              <Link
                key={id}
                {...(jobTitle === null
                  ? {
                      to: '/dashboard/candidates/$candidateId',
                      params: { candidateId: id },
                    }
                  : {
                      to: '/dashboard/applications/$applicationId',
                      params: { applicationId: id },
                    })}
                {...option(id)}
              >
                <Text title={fullName}>
                  {email} · {jobTitle ?? 'Talent pool'}
                </Text>
              </Link>
            )}
          </Group>
          <Group heading="Jobs" {...jobs}>
            {({ id, title, department, location, status }) => (
              <Link
                key={id}
                to="/dashboard/jobs/$jobId"
                params={{ jobId: id }}
                {...option(id)}
              >
                <Text title={title}>
                  {[department, location].filter(Boolean).join(' · ')}
                </Text>
                {status !== 'open' && <Badge>{jobStatuses[status]}</Badge>}
              </Link>
            )}
          </Group>
          <Group heading="Settings" rows={settings}>
            {({ label, ...link }) => (
              <Link key={link.to} {...link} {...option(link.to)}>
                <Text title={label} />
              </Link>
            )}
          </Group>
        </div>
      )}
    </>
  )
}

const MORE = 'More match. Type more to narrow it down.'
const none = { rows: [], more: false }

function Group<T>({
  heading,
  rows,
  more,
  children,
}: {
  heading: string
  rows: T[]
  more?: boolean
  children: (row: T) => ReactNode
}) {
  const headingId = useId()
  if (rows.length === 0) return null
  return (
    <div role="group" aria-labelledby={headingId} className="pb-3">
      <div
        id={headingId}
        className="px-3 pt-2 pb-1.5 text-sm font-medium text-muted-foreground"
      >
        {heading}
      </div>
      {rows.map(children)}
      {more && (
        <p className="px-3 py-1.5 text-[15px] text-muted-foreground">{MORE}</p>
      )}
    </div>
  )
}

function Text({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <span className="grid min-w-0">
      <span className="font-semibold wrap-anywhere">{title}</span>
      {children && (
        <span className="text-[15px] wrap-anywhere text-muted-foreground">
          {children}
        </span>
      )}
    </span>
  )
}
