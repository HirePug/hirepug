import { useQueryClient } from '@tanstack/react-query'
import type { QueryKey } from '@tanstack/react-query'
import { useHydrated } from '@tanstack/react-router'
import { cn } from 'cn'
import {
  Component,
  createRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import type { ReactNode, RefObject } from 'react'
import { personName } from '#/components/feedback.tsx'
import { FormError } from '#/components/form.tsx'
import { DownloadIcon, WarningIcon } from '#/components/icons.tsx'
import { LocalTime } from '#/components/time.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import { MAX_RECEIVED } from '#/lib/application.ts'
import { isUnsent } from '#/lib/email-templates.ts'
import {
  addOlderEmails,
  forgetOlderEmails,
  getOlderEmails,
  oldestEmail,
} from '#/lib/functions/applications.ts'
import type {
  ApplicationDetails,
  ApplicationEmail,
} from '#/lib/functions/applications.ts'
import { splitQuote } from '#/lib/quoted-text.ts'

type Sent =
  | 'applicationId'
  | 'sender'
  | 'sendAs'
  | 'scheduledFor'
  | 'isAutomatic'
  | 'draft'
  | 'unsentReason'
/** One under "Needs review" was not sent by anyone on the team. */
type Email = Omit<ApplicationEmail, Sent> &
  Partial<Pick<ApplicationEmail, Sent>>

/** How many emails are shown at first. */
const SHOWN = 5

const emailStatuses = {
  queued: 'Sending',
  failed: 'Not delivered',
  replaced: 'Replaced by a newer email',
  scheduled: 'Scheduled',
  canceled: 'Canceled',
  not_sent: 'Not sent',
}

/** Why HirePug stopped a scheduled email, if it did. The badge says it for the
 * daily limit. */
function whyNotSent({ unsentReason, sender, sendAs }: Email) {
  switch (unsentReason) {
    case 'rejected':
      return 'because the candidate was rejected'
    case 'withdrawn':
      return 'because the application was withdrawn'
    case 'deleted':
      return 'because the candidate was deleted'
    case 'sender':
    case 'send_as':
      return `${personName((unsentReason === 'sender' ? sender : sendAs) ?? null)} can't send emails for this job any more.`
    case 'read_only':
      return 'This account was read-only.'
    case 'moved':
      return 'because the candidate was moved to another stage'
    case 'turned_off':
      return 'because the automatic email of this stage was turned off'
    case 'error':
      return 'because of an error in HirePug.'
  }
}

/** What happened to a sent email, unless it simply arrived. */
export function EmailStatus({ email }: { email: Email }) {
  if (email.direction === 'in' || email.status === 'sent') return null
  const why = whyNotSent(email)
  return (
    <>
      <Badge
        variant={
          email.status === 'failed' || email.status === 'not_sent'
            ? 'destructive'
            : 'outline'
        }
        className="align-middle"
      >
        {email.unsentReason === 'daily_limit'
          ? 'Not sent: daily limit'
          : emailStatuses[email.status]}
      </Badge>
      {why && (
        <>
          {' '}
          <span className="min-w-0 wrap-anywhere">{why}</span>
        </>
      )}
    </>
  )
}

/** Says that the automatic email of a stage is one. */
export const automaticEmailText = ({ sender }: Pick<Email, 'sender'>) =>
  `Automatic email, after ${personName(sender ?? null)} moved them`

/** When an email was sent or received, or is to go. */
export const timeOf = ({ status, scheduledFor, createdAt }: Email) =>
  (status === 'scheduled' && scheduledFor) || createdAt

export function isOnScreen(element: HTMLElement) {
  const { top, bottom } = element.getBoundingClientRect()
  return top >= 0 && bottom <= window.innerHeight
}

/** Whether it is in a closed <details>. It then has a size and a place all the
 * same, but nobody sees it, and it moves nothing below it. */
const isInClosed = (element: HTMLElement) =>
  element.closest('details:not([open])') !== null

/** Remembers where an edge of an element is on the screen. Returns what moves the
 * page so that it is there again. */
function rememberPlace(element: HTMLElement, edge: 'top' | 'bottom') {
  const before = element.getBoundingClientRect()[edge]
  const restore = () => {
    const now = element.getBoundingClientRect()
    // Not when it is gone or hidden by then, which would move another page.
    if (now.height > 0) window.scrollBy(0, now[edge] - before)
  }
  return () => {
    restore()
    // Some browsers have moved the page by themselves by then.
    requestAnimationFrame(restore)
  }
}

/** Changes the page without moving an element that someone is looking at. */
export function keepInPlace(element: HTMLElement, change: () => void) {
  const restore = rememberPlace(element, 'top')
  flushSync(change)
  restore()
}

/** Holds what comes below a conversation in place when the conversation changes
 * while all its emails are above the screen: someone can be writing there. Only a
 * class can look at the page right before React changes it. */
class HoldBelow extends Component<{ children: ReactNode }> {
  box = createRef<HTMLDivElement>()

  override getSnapshotBeforeUpdate() {
    const box = this.box.current
    const last = box?.querySelector(':scope > ol > li:last-child')
    const { bottom = 0, height = 0 } = last?.getBoundingClientRect() ?? {}
    // Nothing has a height in a tab that is not open.
    if (!box || height === 0 || bottom > 0 || isInClosed(box)) return null
    const before = box.offsetHeight
    const restore = rememberPlace(box, 'bottom')
    return () => {
      // Otherwise it could only undo a scroll that starts now.
      if (box.offsetHeight !== before) restore()
    }
  }

  override componentDidUpdate(
    _props: unknown,
    _state: unknown,
    restore: (() => void) | null,
  ) {
    restore?.()
  }

  override render() {
    return (
      <div ref={this.box} className="grid scroll-mt-3 grid-cols-1 gap-3">
        {this.props.children}
      </div>
    )
  }
}

/** A value that the page follows a moment later, without moving the element that
 * `find` returns, if it is on the screen. */
function useInPlace<T extends number | undefined>(
  value: T,
  find: () => HTMLElement | null | undefined,
) {
  const [shown, setShown] = useState(value)
  useEffect(() => {
    if (shown === value) return
    // Later, because React cannot change the page at once during an effect, and
    // `showMore` has yet to put the page back where it was.
    queueMicrotask(() => {
      const change = () => setShown(value)
      const element = find()
      const { top = 0, bottom = 0 } = element?.getBoundingClientRect() ?? {}
      const isSeen = bottom > 0 && top < window.innerHeight
      if (element && isSeen && !isInClosed(element))
        keepInPlace(element, change)
      else change()
    })
  }, [value, shown])
  return shown
}

const itemsOf = (list: HTMLElement) => [
  ...list.querySelectorAll<HTMLElement>(':scope > li'),
]
/** The first one that does not end above the screen. */
const firstBelowTop = (items: HTMLElement[]) =>
  items.find((item) => item.getBoundingClientRect().bottom > 0)

/** Adds items to a list without moving what is on the screen, and gives the
 * first of them the focus, unless someone has gone on to another control. With
 * `goThere`, the page then moves to that one if it is not on the screen. */
function showMore(
  list: HTMLElement | null,
  button: HTMLElement,
  goThere: boolean,
  change: () => void,
) {
  // They went to another page or tab. It starts again when they come back.
  if (!list) return
  const { activeElement } = document
  const wasHere = activeElement === button || activeElement === document.body
  const before = itemsOf(list)
  keepInPlace(firstBelowTop(before) ?? before.at(-1) ?? list, change)
  // The button can be gone, and the focus with it.
  const added = wasHere && itemsOf(list).find((item) => !before.includes(item))
  if (!added) return
  added.focus({ preventScroll: true })
  // After `keepInPlace`, which moves the page once more.
  if (goThere)
    requestAnimationFrame(() => {
      if (!isOnScreen(added)) added.scrollIntoView({ block: 'nearest' })
    })
}

/** Gets the emails before the oldest one, and returns what adds them to the
 * page. */
export type LoadOlder = (oldest: ApplicationEmail) => Promise<() => void>

/** For the component that reads the data of a page with emails. */
export function useOlderEmails(queryKey: QueryKey, pageId: string): LoadOlder {
  const queryClient = useQueryClient()
  const [, render] = useState({})
  useEffect(
    () => () => forgetOlderEmails(queryClient, queryKey),
    [queryClient, pageId],
  )
  return async (oldest) => {
    const { id: oldestId, applicationId } = oldest
    try {
      const older = await getOlderEmails({ data: { applicationId, oldestId } })
      return () => {
        addOlderEmails(queryClient, queryKey, oldest, older)
        // Now, for `keepInPlace`: the query tells the page a moment later.
        render({})
      }
    } catch (error) {
      // They may not read them any more. The page then says so.
      void queryClient.invalidateQueries({ queryKey })
      throw error
    }
  }
}

/** How many emails of an application are not loaded, and how many of them are
 * unread. */
export const notLoaded = (
  { total, unread }: ApplicationDetails['mailbox'],
  emails: ApplicationEmail[],
) => ({
  count: total - emails.length,
  unread: unread - emails.filter((email) => email.isUnread).length,
})

export function OlderEmailsButton({
  list,
  goThere = false,
  count,
  unread,
  onPress,
}: {
  /** The list that gets them. */
  list: RefObject<HTMLElement | null>
  /** Whether they can land above the screen, where nobody would see them. */
  goThere?: boolean
  /** How many are not loaded. */
  count: number
  /** How many new ones are not loaded. */
  unread: number
  /** Returns what adds them. */
  onPress: () => Promise<() => void>
}) {
  const hydrated = useHydrated()
  const [state, setState] = useState<'loading' | 'slow'>()
  const loading = state !== undefined
  /** How many were not loaded then. With fewer, the error is not true any more.
   * More is no reason: an old email can be attached by hand. */
  const [failedAt, setFailedAt] = useState<number>()
  if (failedAt !== undefined && count < failedAt) setFailedAt(undefined)
  async function press(button: HTMLElement) {
    if (loading) return
    setState('loading')
    setFailedAt(undefined)
    const timer = setTimeout(() => setState('slow'), 300)
    try {
      const add = await onPress()
      showMore(list.current, button, goThere, () => {
        // At the same time, because on a phone it can have a line of its own.
        setState(undefined)
        add()
      })
    } catch {
      setFailedAt(count)
    } finally {
      clearTimeout(timer)
      setState(undefined)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Button
        variant="secondary"
        size="sm"
        disabled={!hydrated}
        // Not disabled, which would lose the focus.
        aria-disabled={loading}
        className="transition aria-disabled:opacity-50 aria-disabled:delay-300"
        onClick={(event) => press(event.currentTarget)}
      >
        Show older emails{unread > 0 && ` (${unread} new)`}
      </Button>
      <span aria-live="polite" className="text-muted-foreground empty:hidden">
        {state === 'slow' && 'Loading…'}
      </span>
      <FormError>
        {failedAt !== undefined && 'Could not load older emails. Try again.'}
      </FormError>
    </div>
  )
}

function Warning({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p
      id={id}
      className="flex scroll-m-3 gap-2 rounded-2xl bg-cream px-4 py-3 leading-normal"
    >
      <WarningIcon className="mt-0.5 size-[18px]" />
      <span className="min-w-0">{children}</span>
    </p>
  )
}

export const olderUnreadId = 'older-unread'

/** Says above the form of an email that there are unread ones that are not
 * loaded, for whoever does not see the button for them. */
export function OlderUnreadNote({
  unread,
  form,
}: {
  /** How many. */
  unread: number
  form: RefObject<HTMLFormElement | null>
}) {
  // Someone can be writing below it.
  const count = useInPlace(unread, () => form.current)
  if (count <= 0) return null
  return (
    <Warning id={olderUnreadId}>
      {count === 1
        ? '1 older email is still unread. "Show older emails" above loads it.'
        : `${count} older emails are still unread. "Show older emails" above loads them.`}
    </Warning>
  )
}

/** The emails to and from a candidate about one application, the latest at the
 * bottom. */
export function Conversation({
  emails,
  mailbox,
  loadOlder,
  candidateEmail,
  scheduledButtons,
}: {
  /** The newest first, and before them those that are scheduled. */
  emails: ApplicationEmail[]
  mailbox: ApplicationDetails['mailbox']
  loadOlder: LoadOlder
  candidateEmail: string
  /** What can be done with an email that is scheduled. */
  scheduledButtons?: (email: ApplicationEmail) => ReactNode
}) {
  const ordered = [...emails].reverse()
  // "New" stays until the person leaves the page, also once they are read.
  const unread = emails.filter((email) => email.isUnread).map(({ id }) => id)
  const [fresh, setFresh] = useState(unread)
  if (unread.some((id) => !fresh.includes(id))) {
    setFresh([...new Set([...fresh, ...unread])])
  }
  // Later emails come below these, and hide none of them. Those that are
  // scheduled are always shown.
  const [first] = useState(
    ordered.filter(({ status }) => status !== 'scheduled').at(-SHOWN)?.id,
  )
  const [all, setAll] = useState(false)
  const latest = Math.max(
    0,
    ordered.findIndex(({ id }) => id === first),
  )
  // Every new one is shown, because the page goes to the first of them.
  const firstNew = ordered.findIndex(({ id }) => fresh.includes(id))
  const hidden = all ? 0 : firstNew < 0 ? latest : Math.min(latest, firstNew)
  const list = useRef<HTMLOListElement>(null)

  const older = notLoaded(mailbox, emails)

  const limitReachedAt = useInPlace(
    mailbox.limitReachedAt?.getTime(),
    () => list.current && firstBelowTop(itemsOf(list.current)),
  )

  const showAll = () => setAll(true)

  async function showOlder() {
    const [email] = emails
    const oldest = email && oldestEmail(emails, email.applicationId)
    // Unread ones come with the same press, because the button counts them.
    if (!oldest || (hidden > 0 && older.unread <= 0)) return showAll
    const add = await loadOlder(oldest)
    return () => {
      add()
      showAll()
    }
  }

  return (
    <HoldBelow>
      {limitReachedAt && (
        <Warning>
          This application reached the limit of {MAX_RECEIVED} received emails
          in 24 hours on <LocalTime at={new Date(limitReachedAt)} after="." />{' '}
          HirePug does not store emails above the limit, so an answer may be
          missing.
        </Warning>
      )}
      {(hidden > 0 || older.count > 0) && (
        <OlderEmailsButton
          list={list}
          count={older.count}
          unread={older.unread}
          onPress={showOlder}
        />
      )}
      <ol ref={list} className="grid grid-cols-1 gap-3">
        {ordered.slice(hidden).map((email) => (
          <Message
            key={email.id}
            email={email}
            isNew={fresh.includes(email.id)}
            candidateEmail={candidateEmail}
          >
            {email.status === 'scheduled' && scheduledButtons?.(email)}
          </Message>
        ))}
      </ol>
      {emails.some((email) => email.direction === 'in') && <AddressNote />}
    </HoldBelow>
  )
}

export function AddressNote() {
  return (
    <p className="text-sm text-muted-foreground">
      HirePug shows the address an email gives. It does not prove who wrote it.
    </p>
  )
}

export function Message({
  email,
  isNew = false,
  candidateEmail,
  className,
  children,
}: {
  email: Email
  isNew?: boolean
  candidateEmail: string
  className?: string
  /** Shown below the email. */
  children?: ReactNode
}) {
  const received = email.direction === 'in'
  const isOther =
    received &&
    email.fromAddress?.toLowerCase() !== candidateEmail.toLowerCase()
  return (
    <li
      id={email.id}
      tabIndex={-1}
      className={cn(
        'grid max-w-[92%] scroll-mt-3 grid-cols-1 gap-2 rounded-2xl border px-4 py-3',
        received
          ? 'justify-self-start border-input bg-background'
          : 'justify-self-end border-transparent bg-tint-strong',
        className,
      )}
    >
      <div className="grid gap-0.5 wrap-anywhere">
        <p>
          {received ? (
            <>
              {/* They choose the name, so it must not hide or turn around the
                  real address. */}
              {email.fromName && (
                <>
                  <bdi className="font-semibold">{email.fromName}</bdi>{' '}
                </>
              )}
              <bdi
                className={
                  email.fromName ? 'text-muted-foreground' : 'font-semibold'
                }
              >
                {email.fromAddress}
              </bdi>
            </>
          ) : (
            <span className="font-semibold">
              {email.sendAs ??
                email.sender ??
                (email.isAutomatic ? personName(null) : 'Automatic email')}
            </span>
          )}
          {isNew && (
            <>
              {' '}
              <Badge className="align-middle">New</Badge>
            </>
          )}
        </p>
        {(email.isAutomatic || email.sendAs) && (
          <p className="text-sm text-muted-foreground">
            {email.isAutomatic
              ? automaticEmailText(email)
              : `${isUnsent(email.status) ? 'Scheduled' : 'Sent'} by ${personName(email.sender ?? null)}`}
          </p>
        )}
        <p className="font-medium">{email.subject || '(no subject)'}</p>
      </div>
      {isOther && (
        <p className="flex gap-2 rounded-xl bg-cream px-3 py-2 text-[15px]">
          <WarningIcon className="mt-0.5 size-[18px]" />
          <span className="min-w-0 wrap-anywhere">
            Not the candidate's address. Their details say{' '}
            <bdi>{candidateEmail}</bdi>.
          </span>
        </p>
      )}
      <EmailText body={email.body} received={received} />
      {email.attachments.length > 0 && (
        <Files files={email.attachments} received={received} />
      )}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <LocalTime at={timeOf(email)} />
        <EmailStatus email={email} />
      </p>
      {children}
    </li>
  )
}

/** What came with an email. Whoever attached it chose the names. */
function Files({
  files,
  received,
}: {
  files: Email['attachments']
  received: boolean
}) {
  const missing = received ? files.filter(({ fileId }) => !fileId) : []
  return (
    <>
      <ul aria-label="Attachments" className="grid grid-cols-1 gap-2">
        {files.map(({ name, fileId, notFetched }, index) => (
          <li key={index} className="wrap-anywhere">
            {fileId ? (
              <a
                href={`/api/files/${fileId}`}
                // Or the browser asks about unsaved changes, as if this left
                // the page.
                download
                className="inline-flex items-start gap-2 font-semibold text-link hover:text-primary"
              >
                <DownloadIcon className="mt-0.5 size-[18px]" />
                <span className="min-w-0">
                  Download <bdi>{name}</bdi>
                </span>
              </a>
            ) : (
              <>
                <bdi>{name}</bdi>{' '}
                <Badge variant="outline" className="align-middle">
                  {notFetched ? 'Not fetched' : 'Not saved'}
                </Badge>
              </>
            )}
          </li>
        ))}
      </ul>
      {missing.some(({ notFetched }) => !notFetched) && (
        <p className="text-sm text-muted-foreground">
          HirePug could not save every file. It takes PDF, DOC and DOCX files of
          up to 10 MB, at most 20 per email.
        </p>
      )}
      {missing.some(({ notFetched }) => notFetched) && (
        <p className="text-sm text-muted-foreground">
          HirePug could not fetch every file. Those marked “Not fetched” may be
          fine: ask for them to be sent again.
        </p>
      )}
    </>
  )
}

function EmailText({ body, received }: { body: string; received: boolean }) {
  const { text, quote } = useMemo(
    () => (received ? splitQuote(body) : { text: body, quote: '' }),
    [body, received],
  )
  const [open, setOpen] = useState(false)
  if (!body.trim()) {
    return <p className="text-muted-foreground">This email has no text.</p>
  }
  return (
    <div className="grid grid-cols-1 justify-items-start">
      <LongText text={text} />
      {quote && (
        <>
          <Button
            variant="link"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? 'Hide quoted text' : 'Show quoted text'}
          </Button>
          {open && (
            <div className="grid grid-cols-1 justify-items-start border-l-2 border-input pl-3 text-muted-foreground">
              <LongText text={quote} />
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** A text that is cut off when it is very long, with a button for the rest. */
function LongText({ text }: { text: string }) {
  const paragraph = useRef<HTMLParagraphElement>(null)
  const [isLong, setIsLong] = useState(false)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const element = paragraph.current
    if (!element || open) return
    const measure = () => {
      // Nothing has a height in a tab that is not open.
      if (element.clientHeight > 0)
        setIsLong(element.scrollHeight > element.clientHeight + 1)
    }
    measure()
    // Before the browser draws it, or what is below would jump.
    const observer = new ResizeObserver(() => flushSync(measure))
    observer.observe(element)
    return () => observer.disconnect()
  }, [open])
  return (
    <>
      <p
        ref={paragraph}
        className={cn(
          'leading-normal wrap-anywhere whitespace-pre-line',
          !open && 'line-clamp-20',
        )}
      >
        {text.trim()}
      </p>
      {isLong && (
        <Button
          variant="link"
          aria-expanded={open}
          onClick={(event) => {
            if (open) keepInPlace(event.currentTarget, () => setOpen(false))
            else setOpen(true)
          }}
        >
          {open ? 'Show less' : 'Show all'}
        </Button>
      )}
    </>
  )
}
