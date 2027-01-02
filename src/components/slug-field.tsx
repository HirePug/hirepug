import { useEffect, useId, useState } from 'react'
import { checkSlug } from '#/lib/functions/organization.ts'

/** A line under a field. Loud ones are problems or warnings. */
export type FieldNote = { text: string; loud?: boolean }

export const noteClass = (loud?: boolean) =>
  `text-[15px] leading-[1.45] [overflow-wrap:anywhere] ${loud ? 'font-semibold text-destructive' : 'text-muted-foreground'}`

/** The company's public address, checked while typing. */
export function SlugField({
  value,
  onChange,
  onBlur,
  base,
  current,
  error,
  note,
}: {
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  /** What comes before the company's part of the address. */
  base: string
  /** The saved address, when changing an existing organization. */
  current?: string
  error?: string
  /** Replaces the usual line under the field, unless there is a problem. */
  note?: FieldNote
}) {
  const id = useId()
  const [checked, setChecked] = useState<{
    slug: string
    problem: string | null
  }>()

  useEffect(() => {
    if (!value || value === current) return
    let stale = false
    const timer = setTimeout(async () => {
      try {
        const problem = await checkSlug({ data: { slug: value } })
        if (!stale) setChecked({ slug: value, problem })
      } catch {
        // Only a preview. Saving checks the address again.
      }
    }, 300)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [value, current])

  const result =
    value && value !== current && checked?.slug === value ? checked : undefined
  const host = base.replace(/^https?:\/\//, '')
  const problem = result?.problem ?? error
  const usual: FieldNote = note ?? {
    text: `Candidates will find your jobs at ${host}/${value || 'your-company'}.`,
  }
  const shown: FieldNote = problem
    ? { text: problem, loud: true }
    : result && !note
      ? { text: `${host}/${value} is available.` }
      : usual
  return (
    <div className="flex max-w-[520px] min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[15px] font-semibold">
        Careers page address
      </label>
      <div
        className={`flex h-12 items-stretch overflow-clip rounded-[14px] border border-input focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-ring ${problem ? 'border-2 border-destructive' : ''}`}
      >
        <label
          htmlFor={id}
          className="flex max-w-[60%] min-w-0 items-center border-r border-[#c6d8ea] bg-tint pr-3 pl-3.5 text-muted-foreground"
        >
          <span className="truncate">{host}/</span>
        </label>
        <input
          id={id}
          name="slug"
          value={value}
          onChange={(event) => onChange(event.target.value.toLowerCase())}
          onBlur={onBlur}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={problem ? true : undefined}
          aria-describedby={`${id}-note`}
          className="min-w-48 flex-1 bg-background px-3.5 outline-none focus-visible:outline-none"
        />
      </div>
      <div className="grid *:[grid-area:1/1]">
        <span id={`${id}-note`} role="status" className={noteClass(shown.loud)}>
          {shown.text}
        </span>
        {/* Keeps its room: the answer comes later, and can be a line shorter. */}
        {result && (
          <span aria-hidden className={`invisible ${noteClass(usual.loud)}`}>
            {usual.text}
          </span>
        )}
      </div>
    </div>
  )
}
