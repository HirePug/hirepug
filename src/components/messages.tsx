import { useEffect, useRef } from 'react'
import { Toaster } from 'sonner'

/** Around a message, and below it when nothing sticks to the bottom. */
const gap = 12
const edge = 16

/** How far messages behind the front one stick out above it: sonner's gap. */
const peek = 14

/** What sticks to the bottom of the window. */
const barSelector = 'main :is([data-save-bar], [data-table-note]:not(:empty))'

const dialogSelector =
  '[data-slot=dialog-content], [data-slot=alert-dialog-content]'

/** Keeps the bar of a page where it is while there is room for a message below
 * the page: what is before the bar then scrolls on, to above the message. */
function holdBar(bar: HTMLElement, room: number) {
  const holder = bar.closest<HTMLElement>('[data-message-room]')
  // Not a note in the middle of a page.
  if (!holder || bar.parentElement !== holder) return
  // Where it is when it does not stick.
  bar.style.position = 'static'
  const { top } = bar.getBoundingClientRect()
  bar.style.position = ''
  // The gap is of the box that lays it out.
  const box = holder.closest(':not(.contents)') ?? holder
  const added = room + (parseFloat(getComputedStyle(box).rowGap) || 0)
  const { scrollHeight } = document.documentElement
  const end = Math.max(0, scrollHeight - added - window.innerHeight)
  bar.style.setProperty('--bar-top', `${top + window.scrollY - end}px`)
}

/** Lets a dialog that would reach behind a message, which starts at `start`, end
 * above it. Its top and what is in it stay where they are. */
function fitDialog(dialog: HTMLElement, start: number) {
  const { style } = dialog
  const scrolled = [dialog, ...dialog.querySelectorAll('*')]
    .filter(({ scrollTop }) => scrollTop > 0)
    .map((box) => ({ box, scrollTop: box.scrollTop }))
  // As it is without a message.
  for (const name of ['top', 'translate', 'max-height', 'overflow-y'])
    style.removeProperty(name)
  const box = dialog.getBoundingClientRect()
  // Not the height of the box, which is smaller while the dialog zooms in.
  const height = dialog.offsetHeight
  const top = box.top + (box.height - height) / 2
  if (top + height > start) {
    style.top = `${top}px`
    style.translate = '-50% 0'
    style.maxHeight = `${start - gap - top}px`
    style.overflowY = 'auto'
  }
  for (const { box: part, scrollTop } of scrolled) part.scrollTop = scrollTop
}

/** Puts the messages above what sticks to the bottom of the window, and makes
 * room for them. The rest is in `src/styles.css`. */
function place(messages: HTMLElement) {
  const root = document.documentElement
  const front = messages.querySelector<HTMLElement>('[data-front=true]')
  const shown = messages.querySelectorAll('[data-removed=false]')
  const stays = messages.querySelector(
    '[data-removed=false] [data-close-button]',
  )
  const bars = document.querySelectorAll<HTMLElement>(barSelector)
  const height = front
    ? front.offsetHeight + peek * Math.min(Math.max(shown.length - 1, 0), 2)
    : 0

  root.toggleAttribute('data-message-stays', Boolean(stays))
  const room = height + 2 * gap
  root.style.setProperty('--message-room', `${room}px`)
  let bottom = edge
  // Above a bar that sticks. At the top of a page it can hang partly below the
  // window, and the scroll to what gets the focus lifts it, with the message.
  let stuck = edge
  for (const bar of bars) {
    if (stays) holdBar(bar, room)
    const box = bar.getBoundingClientRect()
    const reaches = box.bottom > window.innerHeight - edge - height - gap
    if (reaches && box.top < window.innerHeight)
      bottom = Math.max(bottom, window.innerHeight - box.top + gap)
    const below = parseFloat(getComputedStyle(bar).bottom)
    stuck = Math.max(stuck, below + box.height + gap)
  }
  // The last one keeps its place while it fades out.
  if (front) root.style.setProperty('--message-bottom', `${bottom}px`)
  const top = Math.max(bottom, stuck) + height + gap
  root.style.setProperty('--message-top', `${top}px`)

  const start =
    shown.length > 0 ? window.innerHeight - bottom - height : Infinity
  for (const dialog of document.querySelectorAll<HTMLElement>(dialogSelector))
    fitDialog(dialog, start)
}

/** The messages that float over the page. At the bottom, because the page
 * scrolls there: at the top, they would cover the menu and the title. Open menus
 * and lists of options are above them, with a higher z-index. */
export function Messages() {
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    const messages = section.current
    if (!messages) return
    const root = document.documentElement
    let used = false
    const update = () => {
      // Once more after the last message has gone.
      const using = messages.childElementCount > 0
      if (using || used) place(messages)
      used = using
    }
    const sizes = new ResizeObserver(update)
    sizes.observe(document.body)
    const changes = new MutationObserver(update)
    changes.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: ['data-front', 'data-removed', 'data-table-note'],
    })
    const listener = new AbortController()
    const { signal } = listener
    window.addEventListener('scroll', update, { passive: true, signal })
    window.addEventListener('resize', update, { signal })
    // Only Tab scrolls the page away from a message. Not a menu that closes and
    // gives the focus back.
    window.addEventListener(
      'keydown',
      ({ key }) => root.toggleAttribute('data-tabbing', key === 'Tab'),
      { capture: true, signal },
    )
    window.addEventListener(
      'pointerdown',
      () => root.removeAttribute('data-tabbing'),
      { capture: true, signal },
    )
    return () => {
      sizes.disconnect()
      changes.disconnect()
      listener.abort()
      root.removeAttribute('data-message-stays')
      root.removeAttribute('data-tabbing')
    }
  }, [])
  const offset = { bottom: 'var(--message-bottom)' }
  return (
    <Toaster
      ref={section}
      position="bottom-center"
      offset={offset}
      mobileOffset={offset}
      // In the middle of the page, which has 240px at its left, with the menu,
      // and 24px at its right.
      className="md:ml-[108px]!"
      toastOptions={{ closeButtonAriaLabel: 'Close message' }}
    />
  )
}
