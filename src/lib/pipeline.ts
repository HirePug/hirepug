import type { ApplicationOrigin } from '#/lib/application.ts'
import type { StageKind } from '#/lib/jobs.ts'

// How a job's stages and the people in them are shown on its pages.

const STEP_COLORS = ['#5694D6', '#C0814B', '#8064A2', '#2E8794', '#B4475F']

/** The dot colour of a stage. An in-between one gets its own from its place in
 * the job's list, where Applied is 0. */
export const stageColor = (kind: StageKind, position: number) =>
  ({
    applied: 'var(--primary)',
    in_progress: STEP_COLORS.at((position - 1) % STEP_COLORS.length)!,
    offer: 'var(--foreground)',
    hired: 'var(--success)',
  })[kind]

/** What an empty column on the board says. Nothing for who cannot move people
 * there. */
export function stageHint(
  { name, kind }: { name: string; kind: StageKind },
  canMove: boolean,
) {
  if (kind === 'applied') return 'New applicants show up here.'
  if (!canMove) return undefined
  if (kind === 'hired') return 'Move people here when they say yes.'
  if (kind === 'offer') return 'Move people here when you make an offer.'
  if (/screen/i.test(name)) return 'Move people here to screen them.'
  if (/interview/i.test(name)) {
    return 'Move people here when you want to meet them.'
  }
  return 'Move people here when they reach this step.'
}

const DAY = 86_400_000
const utcDay = (date: Date) =>
  Math.floor(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) /
      DAY,
  )

/** "Applied 3d ago", or "Added" by the team, in whole calendar days. Short, to
 * fit on one line of a card. */
export function appliedAgo(
  { origin, appliedAt }: { origin: ApplicationOrigin; appliedAt: Date },
  now = new Date(),
) {
  const verb = origin === 'sourced' ? 'Added' : 'Applied'
  const days = utcDay(now) - utcDay(appliedAt)
  if (days <= 0) return `${verb} today`
  if (days === 1) return `${verb} yesterday`
  return `${verb} ${days}d ago`
}

export const boardOrders = {
  wait: 'Longest wait first',
  newest: 'Newest first',
}
export type BoardOrder = keyof typeof boardOrders

/** The cards in the order chosen. People who applied together keep theirs. */
export function sortCards<T extends { appliedAt: Date }>(
  cards: T[],
  order: BoardOrder,
): T[] {
  const sign = order === 'wait' ? 1 : -1
  // Sorting is stable, so ties keep the order they came in.
  return [...cards].sort(
    (a, b) => sign * (a.appliedAt.getTime() - b.appliedAt.getTime()),
  )
}
