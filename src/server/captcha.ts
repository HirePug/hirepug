import { createChallenge, randomInt, verifySolution } from 'altcha-lib'
import type { Challenge } from 'altcha-lib/types'
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2'
import { z } from 'zod'
import { claimSolution } from '#/server/db/rate-limit.ts'
import { getEnv } from '#/server/env.ts'

// Proof of work against spam: the browser has to find a number, which takes it
// a moment and the server almost nothing.

/** A used solution is forgotten after ten minutes. A minute less, so that a
 * request that takes long, or a clock that is off, cannot use it again. */
const LIFETIME_MS = 9 * 60_000

// Together, how long solving takes. The browser tries the numbers from 0. The
// answer can be any of them: a bot would skip those that it never is.
const COST = 5000
const MAX_NUMBER = 1000

/** Undefined when the check is off. */
const secret = () => {
  const { CAPTCHA_DRIVER, ALTCHA_HMAC_KEY } = getEnv()
  return CAPTCHA_DRIVER === 'altcha' ? ALTCHA_HMAC_KEY : undefined
}

export async function makeChallenge(): Promise<Challenge | undefined> {
  const hmacSignatureSecret = secret()
  if (!hmacSignatureSecret) return undefined
  return createChallenge({
    algorithm: 'PBKDF2/SHA-256',
    cost: COST,
    counter: randomInt(MAX_NUMBER),
    deriveKey,
    expiresAt: new Date(Date.now() + LIFETIME_MS),
    hmacSignatureSecret,
  })
}

// The signature covers all parameters, so anything left out here is refused.
const answerSchema = z.object({
  challenge: z.object({
    parameters: z.object({
      algorithm: z.string(),
      nonce: z.string(),
      salt: z.string(),
      cost: z.number(),
      keyLength: z.number(),
      keyPrefix: z.string(),
      expiresAt: z.number(),
    }),
    signature: z.string(),
  }),
  solution: z.object({ counter: z.number(), derivedKey: z.string() }),
})

function readAnswer(value: unknown) {
  try {
    return answerSchema.parse(JSON.parse(String(value)))
  } catch {
    return undefined
  }
}

/** Whether a form came with a good solution, which then counts as used. True
 * when the check is off. */
export async function passesCaptcha(value: unknown): Promise<boolean> {
  const hmacSignatureSecret = secret()
  if (!hmacSignatureSecret) return true
  const answer = readAnswer(value)
  if (!answer) return false
  const { verified } = await verifySolution({
    ...answer,
    deriveKey,
    hmacSignatureSecret,
  })
  return verified && claimSolution(answer.challenge.signature)
}
