/** Remembers where an edge of an element is on the screen. Returns what moves the
 * page so that it is there again. */
export function rememberPlace(element: HTMLElement, edge: 'top' | 'bottom') {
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
