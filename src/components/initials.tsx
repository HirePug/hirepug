/** The first letters of the first and last name, such as "SW". */
export function initialsOf(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean)
  const first = words.at(0)?.at(0) ?? ''
  const last = words.length > 1 ? (words.at(-1)?.at(0) ?? '') : ''
  return (first + last).toUpperCase()
}

/** A round badge with a person's initials. */
export function Initials({
  name,
  className = 'size-10 bg-tint-strong text-sm text-link',
}: {
  name: string
  className?: string
}) {
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center rounded-full font-bold ${className}`}
    >
      {initialsOf(name)}
    </span>
  )
}
