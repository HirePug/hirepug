import { cn } from 'cn'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { ReactNode } from 'react'
import { personName } from '#/components/feedback.tsx'
import { DownloadIcon, WarningIcon } from '#/components/icons.tsx'
import { LocalTime } from '#/components/time.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import type { ApplicationDetails } from '#/lib/functions/applications.ts'
import { splitQuote } from '#/lib/quoted-text.ts'

type Sent = 'applicationId' | 'sender' | 'sendAs'
/** One under "Needs review" was not sent by anyone on the team. */
type Email = Omit<ApplicationDetails['emails'][number], Sent> &
  Partial<Pick<ApplicationDetails['emails'][number], Sent>>

/** How many emails are shown at first. */
const SHOWN = 5

const emailStatuses = {
  queued: 'Sending',
  failed: 'Not delivered',
  replaced: 'Replaced by a newer email',
}

/** What happened to a sent email, unless it simply arrived. */
export function EmailStatus({ email }: { email: Email }) {
  if (email.direction === 'in' || email.status === 'sent') return null
  return (
    <Badge
      variant={email.status === 'failed' ? 'destructive' : 'outline'}
      className="align-middle"
    >
      {emailStatuses[email.status]}
    </Badge>
  )
}

/** Changes the page without moving an element that someone is looking at. */
function keepInPlace(element: HTMLElement, change: () => void) {
  const { top } = element.getBoundingClientRect()
  flushSync(change)
  const restore = () =>
    window.scrollBy(0, element.getBoundingClientRect().top - top)
  restore()
  // Some browsers have moved the page by themselves by then.
  requestAnimationFrame(restore)
}

/** The emails to and from a candidate about one application, the latest at the
 * bottom. */
export function Conversation({
  emails,
  candidateEmail,
}: {
  /** The newest first. */
  emails: Email[]
  candidateEmail: string
}) {
  const ordered = [...emails].reverse()
  // "New" stays until the person leaves the page, also once they are read.
  const unread = emails.filter((email) => email.isUnread).map(({ id }) => id)
  const [fresh, setFresh] = useState(unread)
  if (unread.some((id) => !fresh.includes(id))) {
    setFresh([...new Set([...fresh, ...unread])])
  }
  // Later emails come below these, and hide none of them.
  const [first] = useState(ordered.at(-SHOWN)?.id)
  const [all, setAll] = useState(false)
  const latest = Math.max(
    0,
    ordered.findIndex(({ id }) => id === first),
  )
  // Every new one is shown, because the page goes to the first of them.
  const firstNew = ordered.findIndex(({ id }) => fresh.includes(id))
  const hidden = all ? 0 : firstNew < 0 ? latest : Math.min(latest, firstNew)
  const list = useRef<HTMLOListElement>(null)

  function showEarlier() {
    const top = list.current?.firstElementChild
    if (top instanceof HTMLElement) keepInPlace(top, () => setAll(true))
    // The button has gone, and the focus with it.
    const earliest = list.current?.firstElementChild
    if (earliest instanceof HTMLElement) earliest.focus({ preventScroll: true })
  }

  return (
    <div className="grid grid-cols-1 gap-3">
      {hidden > 0 && (
        <Button
          variant="secondary"
          size="sm"
          className="justify-self-center"
          onClick={showEarlier}
        >
          Show {hidden} earlier {hidden === 1 ? 'email' : 'emails'}
        </Button>
      )}
      <ol ref={list} className="grid grid-cols-1 gap-3">
        {ordered.slice(hidden).map((email) => (
          <Message
            key={email.id}
            email={email}
            isNew={fresh.includes(email.id)}
            candidateEmail={candidateEmail}
          />
        ))}
      </ol>
      {emails.some((email) => email.direction === 'in') && <AddressNote />}
    </div>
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
              {email.sendAs ?? email.sender ?? 'Automatic email'}
            </span>
          )}
          {isNew && (
            <>
              {' '}
              <Badge className="align-middle">New</Badge>
            </>
          )}
        </p>
        {email.sendAs && (
          <p className="text-sm text-muted-foreground">
            Sent by {personName(email.sender ?? null)}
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
      {email.attachments.length > 0 && <Files files={email.attachments} />}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <LocalTime at={email.createdAt} />
        <EmailStatus email={email} />
      </p>
      {children}
    </li>
  )
}

/** What came with an email. The sender chose the names. */
function Files({ files }: { files: Email['attachments'] }) {
  return (
    <>
      <ul aria-label="Attachments" className="grid grid-cols-1 gap-2">
        {files.map(({ name, fileId }, index) => (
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
                  Not saved
                </Badge>
              </>
            )}
          </li>
        ))}
      </ul>
      {files.some(({ fileId }) => !fileId) && (
        <p className="text-sm text-muted-foreground">
          HirePug could not save every file. It takes PDF, DOC and DOCX files of
          up to 10 MB, at most 20 per email.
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
