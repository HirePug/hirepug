import { useSuspenseQuery } from '@tanstack/react-query'
import { viewerQuery } from '#/lib/functions/session.ts'

/** Whether the company is on trial. Never with billing off. */
export function useOnTrial() {
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  return typeof viewer?.billing?.trialDaysLeft === 'number'
}
