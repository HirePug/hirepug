import { useState } from 'react'
import type { ComponentProps } from 'react'
import { cn } from 'cn'

/** Whether the field came with the page, so that React only takes it over. If so,
 * from now on it keeps its text and its cursor when React sets `defaultValue`. */
function takeOver(id?: string) {
  if (typeof document === 'undefined' || !id) return false
  const field = document.getElementById(id)
  if (!(field instanceof HTMLTextAreaElement)) return false
  // A browser leaves a field alone once its `value` was set, also to the same.
  const { value } = field
  field.value = value
  return true
}

/** Needs an `id` to keep what is typed while the page's scripts take it over. With
 * a saved text, it also needs a form with `autoComplete="off"`, or what the browser
 * fills in after Back or a reload looks typed. Safari only listens to a form. */
function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  const { id, value, defaultValue } = props
  const [wasThere] = useState(() => takeOver(id))
  // While it takes over a field, React writes the saved text into it, over what
  // was typed meanwhile, but only if that text is a string. A list with the text
  // means the same everywhere else.
  const unwritten = (text: typeof value) =>
    wasThere && text !== undefined ? [String(text)] : text
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex field-sizing-content min-h-24 w-full resize-y rounded-[14px] border border-input bg-background px-3.5 py-3 text-base leading-normal transition-colors placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-2 aria-invalid:border-destructive dark:bg-input/30',
        className,
      )}
      {...props}
      value={unwritten(value)}
      defaultValue={unwritten(defaultValue)}
    />
  )
}

export { Textarea }
