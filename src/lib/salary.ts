/** Reads an amount as people type it, such as "28,000" or "28k". */
export function readAmount(text: string): number | null {
  const match = text
    .trim()
    .toLowerCase()
    .replace(/[,\s]/g, '')
    .match(/^(\d+(?:\.\d+)?)(k?)$/)
  return match ? Number(match[1]) * (match[2] ? 1000 : 1) : null
}

/** What the salary fields say under them while someone types. */
export function salaryNote(
  from: string,
  to: string,
  currency: string,
  period: string,
): { text: string; problem: boolean } {
  const min = readAmount(from)
  const max = readAmount(to)
  if ((from.trim() && min === null) || (to.trim() && max === null)) {
    return { text: 'Use numbers only, such as 28,000 or 28k.', problem: true }
  }
  if (min !== null && max !== null && min > max) {
    return { text: '"To" should be higher than "From".', problem: true }
  }
  let money = (value: number) => String(value)
  try {
    const format = new Intl.NumberFormat('en', {
      style: 'currency',
      currency,
      maximumFractionDigits: 2,
      minimumFractionDigits: 0,
    })
    money = (value) => format.format(value)
  } catch {
    // An unknown currency code shows plain numbers until it is fixed.
  }
  const range =
    min !== null && max !== null
      ? min === max
        ? money(min)
        : `${money(min)} to ${money(max)}`
      : min !== null
        ? `From ${money(min)}`
        : max !== null
          ? `Up to ${money(max)}`
          : ''
  return range
    ? { text: `People will see: ${range} ${period}`, problem: false }
    : { text: 'No salary will be shown on the job post.', problem: false }
}
