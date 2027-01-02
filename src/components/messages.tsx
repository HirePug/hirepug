import { useEffect, useRef } from 'react'
import { Toaster, toast } from 'sonner'

/** Around a message, and below it when nothing sticks to the bottom. */
const gap = 12
const edge = 16

/** How far messages behind the front one stick out above it: sonner's gap. */
const peek = 14

/** What sticks to the bottom of the window. */
const barSelector = 'main :is([data-save-bar], [data-table-note]:not(:empty))'

const dialogSelector =
  '[data-slot=dialog-content], [data-slot=alert-dialog-content]'

/** How much room there is now below the page, so that its end can scroll to above
 * a message. */
let room = 0

function setRoom(to: number) {
  room = to
  const root = document.documentElement
  root.toggleAttribute('data-room-below', room > 0)
  root.style.setProperty('--room-below', `${room}px`)
  const holder = document.querySelector(
    '[data-message-room]:not(:has([data-message-room]))',
  )
  // The gap is of the box that lays it out.
  const box = holder?.closest(':not(.contents)')
  const boxGap = (box && parseFloat(getComputedStyle(box).rowGap)) || 0
  root.style.setProperty('--room-gap', `${boxGap}px`)
  if (room > 0)
    for (const bar of document.querySelectorAll<HTMLElement>(barSelector))
      holdBar(bar)
}

/** Takes away the room that is no longer needed, as far as nothing on the screen
 * moves for it. The rest goes once the person scrolls up. */
function trimRoom(needed: number) {
  // Never at the top, where the page has nowhere to go.
  if (window.scrollY <= 0) return setRoom(needed)
  const { scrollHeight } = document.documentElement
  const below = scrollHeight - window.innerHeight - window.scrollY
  setRoom(Math.max(needed, room - Math.max(0, Math.floor(below))))
}

/** Keeps the bar of a page where it is while there is room below the page: what is
 * before the bar then scrolls on, to above the message. */
function holdBar(bar: HTMLElement) {
  const holder = bar.closest<HTMLElement>('[data-message-room]')
  // Not a note in the middle of a page.
  if (!holder || bar.parentElement !== holder) return
  // Where it is when it does not stick.
  bar.style.position = 'static'
  const { top } = bar.getBoundingClientRect()
  bar.style.position = ''
  const { scrollHeight } = document.documentElement
  const end = Math.max(0, scrollHeight - room - window.innerHeight)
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
  for (const name of [
    'top',
    'translate',
    'max-height',
    'overflow-y',
    'scroll-padding',
  ])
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
    style.scrollPadding = getComputedStyle(dialog).padding
  }
  for (const { box: part, scrollTop } of scrolled) part.scrollTop = scrollTop
}

/** Scrolls by `distance`, also past the end of the page. */
function scrollOn(distance: number) {
  const needed = room
  // More than enough, also for a page that is lower than the window.
  setRoom(room + window.innerHeight)
  window.scrollBy({ top: distance, behavior: 'instant' })
  trimRoom(needed)
}

/** Scrolls a whole box to above the messages, which start at `start`. Its top wins
 * when there is no room for all of it. */
function showWhole(box: HTMLElement, start: number) {
  const { top, bottom } = box.getBoundingClientRect()
  if (top >= 0 && bottom <= start) return
  const ring = parseFloat(getComputedStyle(box).scrollMarginTop)
  const distance = Math.min(Math.max(0, bottom + peek + 2 - start), top - ring)
  if (distance !== 0) scrollOn(distance)
}

/** Scrolls what was pressed to above the messages, which start at `start`: they can
 * ask to press it again. */
function uncover(pressed: HTMLElement, front: HTMLElement, start: number) {
  const box = pressed.getBoundingClientRect()
  const message = front.getBoundingClientRect()
  if (
    // It is gone, or the person has scrolled on.
    box.height === 0 ||
    box.bottom <= 0 ||
    box.top >= window.innerHeight ||
    // The messages are above these.
    pressed.closest(barSelector) ||
    box.right <= message.left ||
    box.left >= message.right
  )
    return
  const dialogs = [...document.querySelectorAll(dialogSelector)].filter(
    // Not one that fades out.
    (dialog) => dialog.getAttribute('data-state') === 'open',
  )
  // Nor for what was in a dialog that fades out: no scroll moves it.
  if (dialogs.length > 0 || pressed.closest(dialogSelector)) {
    // The dialog already ends above the messages.
    if (dialogs.some((dialog) => dialog.contains(pressed)))
      pressed.scrollIntoView({ block: 'nearest' })
    return
  }
  if (box.bottom <= start) return
  // With room for one more message behind the front one, so that the page stays
  // where it is when the next press brings one.
  scrollOn(Math.min(box.bottom + peek + 2 - start, box.top))
}

/** Puts the messages above what sticks to the bottom of the window, and makes
 * room for them. The rest is in `src/styles.css`. */
function place(
  messages: HTMLElement,
  pressed: HTMLElement | null,
  whole: HTMLElement | null,
  kept: HTMLElement | null,
) {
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
  trimRoom(stays ? height + 2 * gap : 0)
  let bottom = edge
  // Above a bar that sticks. At the top of a page it can hang partly below the
  // window, and the scroll to what gets the focus lifts it, with the message.
  let stuck = edge
  for (const bar of bars) {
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
    // The drawer is as tall as the window, and has room for a message at its end.
    if (!dialog.matches('[data-stage-drawer]')) fitDialog(dialog, start)
  if (whole) showWhole(whole, start)
  // Not for a message that is about to go.
  else if (kept && shown.length <= toast.getToasts().length)
    showWhole(kept, Math.min(start, window.innerHeight))
  else if (front && pressed) uncover(pressed, front, start)
}

/** The messages that float over the page. At the bottom, because the page
 * scrolls there: at the top, they would cover the menu and the title. Open menus
 * and lists of options are above them, with a higher z-index. */
export function Messages({
  // In the middle of the page, which has 240px at its left, with the menu, and
  // 24px at its right.
  className = 'md:ml-[108px]!',
}: {
  className?: string
}) {
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    const messages = section.current
    if (!messages) return
    const root = document.documentElement
    const listener = new AbortController()
    const { signal } = listener
    const capture = { capture: true, signal }

    /** The last button or link that was pressed. For a menu, what opened it. */
    let pressed: HTMLElement | null = null
    /** During a press the page stays where it is, or there is no click. */
    let isDown = false
    const remember = ({ target }: Event) => {
      if (
        target instanceof Element &&
        !target.closest(
          '[data-sonner-toaster], [data-radix-popper-content-wrapper]',
        )
      )
        pressed = target.closest<HTMLElement>('a, button') ?? pressed
    }

    /** The close button that Tab reached from a dialog, and what has the focus
     * before and after it there. */
    let stop:
      | {
          button: HTMLElement
          dialog: HTMLElement
          from: HTMLElement
          to: HTMLElement
          back: boolean
        }
      | undefined
    /** A dialog takes the focus back from everything outside, so it must not
     * notice this one. */
    let isQuiet = false
    const focusInDialog = (control: HTMLElement) => {
      control.focus()
      // It can be gone or disabled by now.
      if (document.activeElement !== control) stop?.dialog.focus()
    }

    let used = false
    /** The messages that were there before, and how high they were. */
    let known = new Set<Element>()
    let height = 0
    let isNew = false
    /** What must be seen whole, once the page has scrolled to it. */
    let seen: Element | null = null
    /** Where this, or the browser, left the page after the last change. */
    let leftAt = 0
    const update = () => {
      // What a page keeps in sight until the person goes on: with a scroll, or as
      // the page itself decides.
      const kept = document.querySelector<HTMLElement>('[data-keep-in-sight]')
      // Once more after the last message has gone, and while its room is left.
      const using = messages.childElementCount > 0 || room > 0 || Boolean(kept)
      if (using || used) {
        const shown = [...messages.querySelectorAll('[data-removed=false]')]
        const front = messages.querySelector<HTMLElement>('[data-front=true]')
        const isHigher = (front?.offsetHeight ?? 0) > height
        if (shown.some((one) => !known.has(one) || isHigher)) isNew = true
        known = new Set(shown)
        height = front?.offsetHeight ?? 0
        const whole = document.querySelector<HTMLElement>('[data-show-whole]')
        const isUnseen =
          whole !== seen &&
          shown.length > 0 &&
          !isDown &&
          // The page does not scroll behind a dialog.
          !document.querySelector(dialogSelector)
        if (isUnseen) {
          seen = whole
          // For the next message, until something is pressed.
          pressed = whole ?? pressed
        }
        place(
          messages,
          isNew && !isDown ? pressed : null,
          isUnseen ? whole : null,
          kept,
        )
        if (!isDown) isNew = false
        leftAt = window.scrollY
      }
      used = using
      // Closed, or gone by itself.
      if (
        stop?.button.closest('[data-removed=true]') &&
        document.activeElement === stop.button
      )
        focusInDialog(stop.from)
    }
    const sizes = new ResizeObserver(update)
    sizes.observe(document.body)
    const changes = new MutationObserver(update)
    changes.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: [
        'data-front',
        'data-removed',
        'data-table-note',
        'data-keep-in-sight',
      ],
    })
    window.addEventListener(
      'scroll',
      () => {
        // By the person, also with the scrollbar or a screen reader.
        if (window.scrollY !== leftAt)
          document
            .querySelector('[data-keep-in-sight]')
            ?.removeAttribute('data-keep-in-sight')
        update()
      },
      { passive: true, signal },
    )
    window.addEventListener('resize', update, { signal })
    window.addEventListener(
      'keydown',
      (event) => {
        // Only Tab scrolls the page away from a message. Not a menu that closes
        // and gives the focus back.
        root.toggleAttribute('data-tabbing', event.key === 'Tab')
        if (event.key !== 'Tab') remember(event)
      },
      capture,
    )
    window.addEventListener(
      'pointerdown',
      (event) => {
        root.removeAttribute('data-tabbing')
        remember(event)
        isDown = true
      },
      capture,
    )
    // When the person comes back, what had the focus gets it again, and the page
    // stays where they left it.
    window.addEventListener(
      'blur',
      () => root.removeAttribute('data-tabbing'),
      { signal },
    )
    for (const type of ['pointerup', 'pointercancel'])
      window.addEventListener(
        type,
        () => {
          isDown = false
          // After the click.
          if (isNew) setTimeout(update)
        },
        capture,
      )

    // After what the dialog does with it: Tab goes from its last control to its
    // first one. The close button of a message comes between them.
    window.addEventListener(
      'keydown',
      (event) => {
        const { key, target, shiftKey, defaultPrevented } = event
        if (key !== 'Tab' || !(target instanceof HTMLElement)) return
        if (target === stop?.button && stop.dialog.isConnected) {
          event.preventDefault()
          focusInDialog(shiftKey === stop.back ? stop.to : stop.from)
          return
        }
        const button = messages.querySelector<HTMLElement>(
          '[data-removed=false] [data-close-button]',
        )
        const dialog = target.closest<HTMLElement>(dialogSelector)
        const to = document.activeElement
        if (!defaultPrevented || !button || !dialog) return
        if (!(to instanceof HTMLElement)) return
        stop = { button, dialog, from: target, to, back: shiftKey }
        isQuiet = true
        button.focus()
        isQuiet = false
      },
      { signal },
    )
    for (const type of ['focusin', 'focusout'])
      window.addEventListener(
        type,
        (event) => {
          if (isQuiet) event.stopPropagation()
        },
        capture,
      )

    // A message that comes under a mouse that lies still is not pointed at: it
    // would keep the older ones. Once the mouse moves, it is.
    window.addEventListener(
      'mouseout',
      (event) => {
        const { target, relatedTarget: to } = event
        if (!(target instanceof Node) || !(to instanceof Node)) return
        if (messages.contains(to) && !messages.contains(target))
          event.stopPropagation()
      },
      capture,
    )

    // A message that moves lets a press through, see `src/styles.css`.
    for (const type of ['transitionrun', 'transitionend', 'transitioncancel'])
      messages.addEventListener(
        type,
        ({ target }) => {
          if (target instanceof Element && target.matches('[data-front]'))
            target.toggleAttribute(
              'data-moving',
              target
                .getAnimations()
                .some(
                  (one) =>
                    one instanceof CSSTransition &&
                    one.transitionProperty === 'transform',
                ),
            )
        },
        { signal },
      )
    return () => {
      sizes.disconnect()
      changes.disconnect()
      listener.abort()
      setRoom(0)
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
      className={className}
      toastOptions={{ closeButtonAriaLabel: 'Close message' }}
    />
  )
}
