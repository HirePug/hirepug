export type CsvValue = string | number | Date | null

/**
 * One line of a CSV file. Spreadsheets run text that starts like a formula, and
 * candidates choose their own names, so such text gets an apostrophe in front.
 */
export function csvLine(values: CsvValue[]): string {
  const cells = values.map((value) => {
    if (value === null) return ''
    if (typeof value === 'number') return String(value)
    // Spreadsheets read this form as a date.
    const text =
      value instanceof Date
        ? value.toISOString().slice(0, 16).replace('T', ' ')
        : value.replace(/^[=+\-@\t\r]/, "'$&")
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
  })
  return `${cells.join(',')}\r\n`
}
