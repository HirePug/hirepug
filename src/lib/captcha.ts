import type { Challenge } from 'altcha-lib/types'
import { CAPTCHA_FIELD } from '#/lib/application.ts'
import { getChallenge } from '#/lib/functions/careers.ts'

async function solve(challenge: Challenge) {
  // Loaded only when needed: most instances do not have the check.
  const { solveChallengeWorkers } = await import('altcha-lib')
  return solveChallengeWorkers({
    challenge,
    concurrency: 4,
    createWorker: () =>
      new Worker(new URL('./captcha-worker.ts', import.meta.url), {
        type: 'module',
      }),
  })
}

/** Gets a challenge against spam, solves it and adds the solution to a form. */
export async function addSolution(form: FormData) {
  const challenge = await getChallenge()
  // The check was turned off after the page was opened.
  if (!challenge) return
  const solution = await solve(challenge).catch(() => null)
  if (!solution) {
    throw new Error(
      'The spam check did not finish. Try again, or use another browser.',
    )
  }
  form.set(CAPTCHA_FIELD, JSON.stringify({ challenge, solution }))
}
