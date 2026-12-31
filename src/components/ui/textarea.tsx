import { useLayoutEffect, useState } from 'react'
import type { ComponentProps } from 'react'
import { cn } from 'cn'

/**
 * What was typed and selected before the page's scripts have run. React puts the
 * saved text back while it takes over the page, and moves the cursor. Kept outside
 * the component until then, because React can start over halfway.
 */
const early = new WeakMap<
  Element,
  Pick<
    HTMLTextAreaElement,
    'value' | 'selectionStart' | 'selectionEnd' | 'selectionDirection'
  >
>()

function keepEarly(id?: string) {
  if (typeof document === 'undefined' || !id) return
  const field = document.getElementById(id)
  if (!(field instanceof HTMLTextAreaElement)) return
  // The second time, React may have put the saved text back already.
  if (early.has(field) && field.value === field.defaultValue) return
  const { value, selectionStart, selectionEnd, selectionDirection } = field
  early.set(field, { value, selectionStart, selectionEnd, selectionDirection })
}

function giveBack(id?: string) {
  const field = id && document.getElementById(id)
  if (!(field instanceof HTMLTextAreaElement)) return
  const kept = early.get(field)
  if (!kept) return
  early.delete(field)
  if (field.value !== kept.value) field.value = kept.value
  field.setSelectionRange(
    kept.selectionStart,
    kept.selectionEnd,
    kept.selectionDirection,
  )
}

/** Needs an `id` to keep what is typed before the page's scripts have run. With a
 * saved text, it also needs a form with `autoComplete="off"`, or what the browser
 * fills in after Back or a reload looks typed. Safari only listens to a form. */
function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  const { id } = props
  useState(() => keepEarly(id))
  // Before the effects of what is around it, which read the field.
  useLayoutEffect(() => giveBack(id), [id])
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex field-sizing-content min-h-24 w-full resize-y rounded-[14px] border border-input bg-background px-3.5 py-3 text-base leading-normal transition-colors placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-2 aria-invalid:border-destructive dark:bg-input/30',
        className,
      )}
      {...props}
    />
  )
}

export { Textarea }
