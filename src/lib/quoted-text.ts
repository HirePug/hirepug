// Finds the earlier emails that an answer repeats below its own text. Anyone can
// send an answer, so the patterns only see short lines and the start of each is
// fixed: a hostile text cannot keep the browser busy.

const MAX_LINE = 1000
/** An introduction that is longer than one line is wrapped by the email app. */
const MAX_INTRODUCTION = 3

const isBlank = (line: string) => line.trim() === ''
const isQuoted = (line: string) => line.trimStart().startsWith('>')

const join = (lines: string[]) => lines.map((line) => line.trim()).join(' ')
const hasDate = (text: string) => /\b\d{4}\b|\d[:.]\d\d/.test(text)
const lastSentence = (text: string) => text.split(/[.!?…]\s+|[。！？]/).at(-1)!
/** A sentence of the writer's own: "In your email you wrote:". */
const isOwn = (sentence: string) =>
  /^(?:\p{Lu}.*\sy|Y)ou wrote:$/u.test(sentence) && !hasDate(sentence)
/** Also with a full stop in the name: "On 3 Apr 2026, J. Smith wrote:". */
const isEnglish = (text: string) =>
  /^On\s.*\bwrote:$/.test(text) && !isOwn(lastSentence(text))

/** Whether these lines introduce a quote: "On 3 Apr 2026, at 10:00, Ann wrote:",
 * in any language. An ordinary line can end with a colon too, so there must be
 * a year or a time, or on a single line an address. Not in an earlier sentence,
 * as in "I can do 14:00. About your question:". */
function isIntroduction(lines: string[]) {
  const text = join(lines)
  if (text.length > MAX_LINE || !/[:：]$/.test(text)) return false
  if (lines.length === 1) {
    const introduction = isEnglish(text) ? text : lastSentence(text)
    return hasDate(introduction) || introduction.includes('@')
  }
  // More care with the lines above: they can be the answer itself.
  return (
    !lines.some(isBlank) &&
    hasDate(text) &&
    (isEnglish(text) || /<\s?[^\s<>@]+@[^\s<>@]+>:?(?:\s\S+){0,3}$/.test(text))
  )
}

/** Where the introduction starts that ends right before `end`. `end` itself
 * without one. */
function introductionStart(lines: string[], end: number) {
  const starts = Array.from(
    { length: Math.min(MAX_INTRODUCTION, end) },
    (_, index) => end - 1 - index,
  ).filter((start) => isIntroduction(lines.slice(start, end)))
  const [nearest = end] = starts
  // The date can be on a line above.
  return (
    starts.find((start) => hasDate(join(lines.slice(start, end)))) ?? nearest
  )
}

const field = (line: string | undefined, names: string) =>
  line !== undefined &&
  line.length <= MAX_LINE &&
  new RegExp(`^\\*?(?:${names}):`, 'i').test(line.trimStart())

/** Outlook's lines about the email it repeats. */
function findOutlookHeader(lines: string[]) {
  const start = lines.findIndex(
    (line, at) =>
      (line.length <= MAX_LINE &&
        /^-{2,} ?Original Message ?-{2,}$/i.test(line.trim())) ||
      (field(line, 'From') &&
        field(lines[at + 1], 'Sent|Date') &&
        field(lines[at + 2], 'To') &&
        (field(lines[at + 3], 'Subject') ||
          (field(lines[at + 3], 'Cc') && field(lines[at + 4], 'Subject')))),
  )
  // It draws a line above them.
  return start > 0 && /^\s*_{5,}\s*$/.test(lines[start - 1]!.slice(0, MAX_LINE))
    ? start - 1
    : start
}

/** The `>` lines at the end of the text. */
function findQuotedEnd(lines: string[]) {
  let lastOwn = lines.length - 1
  while (
    lastOwn >= 0 &&
    (isBlank(lines[lastOwn]!) || isQuoted(lines[lastOwn]!))
  )
    lastOwn--
  const first = lines.findIndex((line, at) => at > lastOwn && isQuoted(line))
  return first < 0 ? -1 : introductionStart(lines, lastOwn + 1)
}

/** "On … wrote:", for an email that does not mark the lines after it. */
const findUnmarked = (lines: string[]) =>
  lines.some(isQuoted)
    ? -1
    : lines.findIndex(
        (line, at) =>
          /^\s*On\s/.test(line.slice(0, MAX_LINE)) &&
          [1, 2, 3].some((count) => {
            const introduction = lines.slice(at, at + count)
            return (
              introduction.length === count &&
              introduction.at(-1)!.trimEnd().endsWith('wrote:') &&
              isIntroduction(introduction)
            )
          }),
      )

/** Splits an answer into its own text and the earlier emails below it. Together
 * they are the whole text. `quote` is empty when there is none, or nothing
 * else. */
export function splitQuote(body: string): { text: string; quote: string } {
  const lines = body.split('\n')
  const firstOwn = lines.findIndex((line) => !isBlank(line))
  // The first one: an earlier email can have a quote of another kind in it.
  const at = Math.min(
    ...[findOutlookHeader, findQuotedEnd, findUnmarked]
      .map((find) => find(lines))
      .filter((line) => line > firstOwn),
  )
  if (at === Infinity) return { text: body, quote: '' }
  const text = `${lines.slice(0, at).join('\n')}\n`
  return { text, quote: body.slice(text.length) }
}
