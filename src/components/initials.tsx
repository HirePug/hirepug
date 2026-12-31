/** The first letters of the first and last name, such as "SW". */
export function initialsOf(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean)
  // Not `at(0)`, which gives half of a letter such as 𝒜 or of an emoji.
  const [first = ''] = words[0] ?? ''
  const [last = ''] = words.length > 1 ? words.at(-1)! : ''
  return (first + last).toUpperCase()
}

function RoundBadge({ children }: { children: string }) {
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-full bg-tint-strong text-xs font-bold text-link"
    >
      {children}
    </span>
  )
}

/** A round badge with a person's initials. */
export function Initials({ name }: { name: string }) {
  return <RoundBadge>{initialsOf(name)}</RoundBadge>
}

/** The badges of the first four people, and how many more there are. */
export function InitialsRow({
  people,
}: {
  people: { id: string; name: string }[]
}) {
  return (
    <span className="flex -space-x-1 *:ring-2 *:ring-background group-hover:*:ring-tint">
      {people.slice(0, 4).map(({ id, name }) => (
        <Initials key={id} name={name} />
      ))}
      {people.length > 4 && <RoundBadge>{`+${people.length - 4}`}</RoundBadge>}
    </span>
  )
}
