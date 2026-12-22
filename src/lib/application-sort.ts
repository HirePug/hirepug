/** The columns that the list of applications can be sorted by. */
export const applicationSorts = [
  'name',
  'job',
  'stage',
  'applied',
  'source',
] as const

export type ApplicationSort = {
  by: (typeof applicationSorts)[number]
  dir: 'asc' | 'desc'
}

/** The most rows that "Show more" can reach on one page. */
export const MAX_SHOWN = 10_000
