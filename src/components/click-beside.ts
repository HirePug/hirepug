import { useLayoutEffect } from 'react'

/** The last press that only closed something, see `useClickBeside`. */
let closing: Event | undefined

/**
 * While something is open, the first click or tap beside it only closes it.
 * Nothing else notices that click, and the focus stays where it is.
 */
export function useClickBeside({
  open,
  isInside,
  onClose,
}: {
  open: boolean
  isInside: (target: Element) => boolean
  onClose: () => void
}) {
  // Not useEffect, which can still listen for a moment after it has closed.
  useLayoutEffect(() => {
    if (!open) return
    // On the window, to be the first one that gets it.
    const listener = new AbortController()
    window.addEventListener(
      'pointerdown',
      (event) => {
        if (event.target instanceof Element && isInside(event.target)) return
        event.stopPropagation()
        closing = event
        takeRestOfClick()
        onClose()
      },
      { capture: true, signal: listener.signal },
    )
    return () => listener.abort()
  })
}

/** Takes what follows when a pointer is pressed, up to the click. */
export function takeRestOfClick() {
  const rest = new AbortController()
  const options = { capture: true, signal: rest.signal }
  const take = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
  }
  window.addEventListener('mousedown', take, options)
  for (const type of ['click', 'auxclick'] as const) {
    window.addEventListener(
      type,
      (event) => {
        // From a key, such as Enter on a button.
        if (event.detail === 0) return
        take(event)
        rest.abort()
      },
      options,
    )
  }
  // There is no click when the press became a scroll, for example.
  window.addEventListener('pointerdown', () => rest.abort(), options)
}

/** The last click or tap, which may have opened what is on the screen now. */
let lastClick = { clientX: 0, clientY: 0, timeStamp: 0, detail: 0 }
if (typeof window !== 'undefined') {
  window.addEventListener('click', (event) => (lastClick = event), {
    capture: true,
  })
}

/**
 * For the ref of the dark part behind a dialog, or for something that changes
 * in place. The rest of the double or triple click that did that does nothing,
 * wherever it lands.
 */
export function takeDoubleClick(opened: HTMLElement | null) {
  if (opened) return takeSecondClick(false)
}

/**
 * Call this in a click handler. The rest of its double or triple click does
 * nothing, wherever it lands. `uncounted` is for a quick second press that the
 * browser does not count, because the page changed under the pointer.
 */
export function takeSecondClick(uncounted = true) {
  // From the keyboard.
  if (lastClick.detail === 0) return
  const isAgain = ({ clientX, clientY, timeStamp }: MouseEvent) =>
    timeStamp - lastClick.timeStamp < 500 &&
    // A finger does not land on the same spot twice.
    Math.hypot(clientX - lastClick.clientX, clientY - lastClick.clientY) < 30
  const guard = new AbortController()
  const options = { capture: true, signal: guard.signal }
  /** Whether a press of the mouse still waits for its count, which comes with
   * the mousedown. A menu that opens on the press lets none follow. */
  let waits = false
  /** A press beside a dialog, which would then wait for the click to close. It
   * only gets the press once that turns out to be a new one. */
  let held: PointerEvent | undefined
  window.addEventListener(
    'pointerdown',
    (event) => {
      if (waits) return guard.abort()
      waits = event.pointerType === 'mouse'
      const again = isAgain(event)
      held =
        waits &&
        event.target instanceof Element &&
        event.target.matches('[data-slot=dialog-overlay]')
          ? event
          : undefined
      if (again || held) event.stopPropagation()
      if (waits) return
      // Safari on a phone does not count taps.
      if (again) takeRestOfClick()
      else guard.abort()
    },
    options,
  )
  window.addEventListener(
    'mousedown',
    (event) => {
      if (!waits) return
      if (event.detail === 1 && !(uncounted && isAgain(event))) {
        guard.abort()
        // A list in the dialog can have taken it.
        if (held && held !== closing)
          event.target?.dispatchEvent(new PointerEvent(held.type, held))
        return
      }
      waits = false
      event.preventDefault()
      event.stopPropagation()
      takeRestOfClick()
    },
    options,
  )
  return () => guard.abort()
}
