// Checks and clean-ups for the settings forms, which run while people type.

/** Adds https:// to a web address that has none. */
export const withProtocol = (text: string) => {
  const value = text.trim()
  return !value || /^https?:\/\//i.test(value) ? value : `https://${value}`
}

/** Whether a web address is empty or looks like one. */
export const isWebAddress = (text: string) =>
  !text.trim() ||
  /^https?:\/\/[^\s/]+\.[^\s/]{2,}(\/\S*)?$/i.test(withProtocol(text))

/** A colour code such as #2C715F, or null when it is not one. */
export function hexOf(text: string) {
  let hex = text.trim().replace(/^#/, '')
  if (/^[0-9a-f]{3}$/i.test(hex)) hex = [...hex].map((x) => x + x).join('')
  return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex.toUpperCase()}` : null
}

/** Whether white text is readable on a colour (WCAG AA contrast). */
export function takesWhiteText(hex: string) {
  const [r, g, b] = [1, 3, 5]
    .map((start) => parseInt(hex.slice(start, start + 2), 16) / 255)
    .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)) as [
    number,
    number,
    number,
  ]
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 4.5
}

/** Days to keep candidates, from what someone typed: "90" or "90 days". */
export function daysOf(text: string) {
  const match = /^(\d{1,5})\s*(days?)?$/i.exec(text.trim())
  return match ? Number(match[1]) : null
}
