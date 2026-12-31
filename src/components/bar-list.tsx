/** Horizontal bars with their values, readable as a list. */
export function BarList({
  rows,
  max = Math.max(...rows.map((row) => row.value), 0),
}: {
  rows: { label: string; value: number; text: string; note?: string }[]
  /** What fills a bar. Otherwise the largest value does. */
  max?: number
}) {
  return (
    <ul className="flex flex-col gap-[18px]">
      {rows.map(({ label, value, text, note }, index) => (
        // Two stages can have the same name.
        <li key={index} className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 font-medium wrap-anywhere">{label}</span>
            <span className="shrink-0 font-bold">{text}</span>
          </div>
          <div aria-hidden className="h-3.5 rounded-r bg-[#EAF2FA]">
            <div
              className="h-3.5 rounded-r bg-primary"
              style={{ width: `${max ? (value / max) * 100 : 0}%` }}
            />
          </div>
          {note && (
            <span className="text-sm text-muted-foreground">{note}</span>
          )}
        </li>
      ))}
    </ul>
  )
}
