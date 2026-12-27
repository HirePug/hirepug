import { useLayoutEffect } from 'react'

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
