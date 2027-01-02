import { getEnv } from '#/server/env.ts'

/** The plain address in EMAIL_FROM, which may look like "Name <address>". */
export function senderAddress(): string {
  const from = getEnv().EMAIL_FROM ?? 'hirepug@localhost'
  return from.match(/<([^>]+)>/)?.[1] ?? from
}

/** The name of a person, as the one who gets their email sees it. People choose
 * their names, which must not add an address or a header. */
export const senderName = (name: string) => name.replace(/["\\<>\p{Cc}]/gu, ' ')

/** EMAIL_FROM, with the name of a person in place of the one in it. */
export function senderNamed(name: string | undefined): string | undefined {
  if (!name) return getEnv().EMAIL_FROM
  return `"${senderName(name)}" <${senderAddress()}>`
}
