import { useEffect, useRef, useState } from 'react'
import { Search } from 'lucide-react'

/** Searches while typing. `value` is the search in the page's address. */
export function SearchBox({
  id,
  label,
  value,
  onSearch,
  className = '',
}: {
  id?: string
  label: string
  value: string
  onSearch: (text: string) => void
  className?: string
}) {
  const [text, setText] = useState(value)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const applied = useRef(value)

  // The address changed by itself, such as through the menu or the back button.
  useEffect(() => {
    // What someone is typing right now stays.
    if (value === applied.current || timer.current) return
    applied.current = value
    setText(value)
  }, [value])
  useEffect(() => () => clearTimeout(timer.current), [])

  function search(next: string) {
    setText(next)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      timer.current = undefined
      applied.current = next
      onSearch(next)
    }, 250)
  }

  return (
    <label
      className={`flex h-12 w-full max-w-[280px] items-center gap-2.5 rounded-full border border-input bg-background px-4 text-muted-foreground focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-ring ${className}`}
    >
      <Search className="size-[18px] shrink-0" aria-hidden />
      <input
        id={id}
        type="search"
        aria-label={label}
        placeholder={label}
        maxLength={200}
        className="min-w-0 flex-1 bg-transparent text-ellipsis text-foreground outline-none placeholder:text-muted-foreground"
        value={text}
        onChange={(event) => search(event.target.value)}
      />
    </label>
  )
}
