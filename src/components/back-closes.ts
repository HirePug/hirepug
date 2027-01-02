import type { HistoryLocation, RouterHistory } from '@tanstack/react-router'
import { useLayoutEffect } from 'react'

declare module '@tanstack/history' {
  interface HistoryState {
    /** The entry that Back leaves to close the drawer of a stage. */
    drawer?: true
  }
}

let isOpen = false
/** Whether the last drawer that opened has had its entry. */
let isAdded = false
/** Whether the browser is on that entry, as far as we have heard. */
let isOn = false
/** While the browser is on its way to or from it. */
let isMoving = false

const isDrawer = (state: HistoryLocation['state'] | null) =>
  state?.drawer === true

/** Brings the browser to the entry of an open drawer, and away from it once that
 * has closed. A page that opens on the entry, such as after a reload, stays there:
 * going back by itself would stop a link that someone pressed meanwhile. */
function settle() {
  if (isMoving) return
  const { history } = window
  isOn = isDrawer(history.state)
  if (isOpen && !isAdded) {
    // Not with the `pushState` that the router has put in its place.
    if (!isOn)
      History.prototype.pushState.call(
        history,
        { ...history.state, drawer: true },
        '',
      )
    isAdded = isOn = true
  } else if (isAdded && isOn !== isOpen) {
    // Never adds it again: Back on a phone can skip what was added without a tap.
    isMoving = true
    history.go(isOpen ? 1 : -1)
  }
}

/** Lets Back close what is on top while the drawer of a stage is open: the drawer,
 * or a dialog or list over it. The drawer gets an entry in the browser's history
 * for that, equal to the one of its page. */
export function useBackCloses(isDrawerOpen: boolean) {
  useLayoutEffect(() => {
    isOpen = isDrawerOpen
    if (isOpen) isAdded = false
    settle()
    return () => {
      isOpen = false
      settle()
    }
  }, [isDrawerOpen])
}

/** Keeps from the router that the browser went to or from the entry of a drawer.
 * It would load the page again, and ask about what is typed there. */
export function hideDrawerEntry(
  event: PopStateEvent,
  { location }: RouterHistory,
) {
  const state: HistoryLocation['state'] | null = event.state
  // The entry has the index of its page.
  const stays = state?.__TSR_index === location.state.__TSR_index
  // If neither, the router has gone back to the page, and waits to hear it.
  const isOurs = stays && (isDrawer(state) || isOn)
  const isBack = isOurs && !isDrawer(state) && !isMoving
  isOn = stays && isDrawer(state)
  isMoving = false
  if (isOurs) event.stopImmediatePropagation()
  if (!stays) return
  if (isBack) {
    // Radix knows what is on top, and closes only that.
    if (isOpen)
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }),
      )
    // From a page that opened on the entry, one Back leaves too.
    else window.history.go(-1)
  }
  // Later, when a drawer with nothing to save or to ask has closed.
  setTimeout(settle)
}
