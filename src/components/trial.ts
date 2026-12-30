import { useSuspenseQuery } from '@tanstack/react-query'
import { viewerQuery } from '#/lib/functions/session.ts'

/** Whether the company has what the trial gives, also when the first payment for
 * its plan failed. Never with billing off. */
export function useOnTrial() {
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  return typeof viewer?.billing?.trialDaysLeft === 'number'
}
