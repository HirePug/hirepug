import { createHash } from 'node:crypto'

const line = 'fill="none" stroke-linecap="round"'

/** The circle behind a face and the face itself, in the colours of styles.css. */
const colors = [
  { back: '#fed294', face: '#bfddf7' },
  { back: '#bfddf7', face: '#fed294' },
  { back: '#bfddf7', face: '#fff0d9' },
  { back: '#fed294', face: '#fff0d9' },
]

const shapes = [
  '<circle cx="32" cy="33" r="21"/>',
  '<rect x="12" y="13" width="40" height="40" rx="13"/>',
  '<ellipse cx="32" cy="33" rx="18" ry="23"/>',
  '<ellipse cx="32" cy="34" rx="24" ry="18.5"/>',
  '<path d="M32 11C43 11 45 21 49 32S49 54 32 54S11 43 15 32S21 11 32 11Z"/>',
]

const eyes = [
  '<g stroke="none"><circle cx="24" cy="30" r="3"/><circle cx="40" cy="30" r="3"/></g>',
  '<g stroke="none"><ellipse cx="25" cy="29" rx="2.75" ry="4.5"/><ellipse cx="39" cy="29" rx="2.75" ry="4.5"/></g>',
  `<path ${line} d="M20.5 31q3.5-5 7 0M36.5 31q3.5-5 7 0"/>`,
  '<g stroke="none"><circle cx="27" cy="29" r="3.5"/><circle cx="37" cy="29" r="3.5"/></g>',
  '<g stroke="none"><circle cx="24" cy="29" r="4.75"/><circle cx="40" cy="29" r="4.75"/><g fill="#fff"><circle cx="25.5" cy="27.5" r="1.75"/><circle cx="41.5" cy="27.5" r="1.75"/></g></g>',
]

/** All friendly: a sad or an angry one would colour how a team sees someone. */
const mouths = [
  `<path ${line} d="M27 39q5 5 10 0"/>`,
  `<path ${line} d="M22.5 38q9.5 10.5 19 0"/>`,
  '<path d="M25 38h14a7 7 0 0 1-14 0Z"/>',
  '<path fill="#fff" d="M23 38h18q-2 8-9 8t-9-8Z"/>',
  `<path ${line} d="M24 39q8 7.5 16 0M22.5 40.5l3-3M41.5 40.5l-3-3"/>`,
]

/**
 * A cartoon face for a candidate, as an SVG. It depends on nothing but the id,
 * so it says nothing about the person. Nothing here may suggest a gender, an
 * age or an origin: no hair, clothes or skin tones.
 */
export function drawAvatar(candidateId: string) {
  const hash = createHash('sha256').update(candidateId).digest()
  const pick = <T>(parts: T[], byte: number) =>
    parts[hash[byte]! % parts.length]!
  const { back, face } = pick(colors, 0)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32" fill="${back}"/><g fill="#2f170e" stroke="#2f170e" stroke-width="2.5" stroke-linejoin="round"><g fill="${face}">${pick(shapes, 1)}</g>${pick(eyes, 2)}${pick(mouths, 3)}</g></svg>`
}
