import { z } from 'zod'

// What someone viewed last, for Home. The browser keeps only ids. The server
// looks up the rest, with what the viewer may see by then.

/** More than Home shows, because some may be gone by then. */
const KEPT = 20

const oneSchema = z.object({
  /** As in the address: a person's two pages, and the tabs of a job. */
  page: z.enum([
    'applications',
    'candidates',
    'applicants',
    'details',
    'stages',
    'form',
  ]),
  id: z.string().max(36),
})
export const viewedSchema = z.array(oneSchema).max(KEPT)
export type Viewed = z.output<typeof oneSchema>

/** What the page at an address shows. Undefined for pages that do not count. */
export function viewedAt(pathname: string): Viewed | undefined {
  const [, section, id, tab] =
    /^\/dashboard\/(applications|candidates|jobs)\/([^/]+)(?:\/([^/]+))?$/.exec(
      pathname,
    ) ?? []
  return oneSchema.safeParse({ page: tab ?? section, id }).data
}

/** The last one first. */
export function readViewed(key: string): Viewed[] {
  try {
    return viewedSchema.parse(JSON.parse(localStorage.getItem(key) ?? '[]'))
  } catch {
    // The browser refuses, or it is not ours.
    return []
  }
}

export function rememberViewed(key: string, viewed: Viewed) {
  const others = readViewed(key).filter(
    ({ page, id }) => page !== viewed.page || id !== viewed.id,
  )
  try {
    localStorage.setItem(
      key,
      JSON.stringify([viewed, ...others].slice(0, KEPT)),
    )
  } catch {
    // The browser refuses. Home then goes without.
  }
}
