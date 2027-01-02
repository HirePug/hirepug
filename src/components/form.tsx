import { useHydrated, useRouter } from '@tanstack/react-router'
import { cn } from 'cn'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps, ReactNode, SubmitEvent } from 'react'
import type { z } from 'zod'
import { errorMessage } from '#/components/problem-page.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { Label } from '#/components/ui/label.tsx'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select.tsx'
import { Textarea } from '#/components/ui/textarea.tsx'

type FieldErrors = Record<string, string | undefined>

/** Tells whether a part of the page is still there, and nobody is on the way to
 * another page. For answers that come late. */
export function useIsOpen() {
  const router = useRouter()
  return (part: Element | null) =>
    part?.isConnected === true &&
    router.latestLocation.pathname === router.state.resolvedLocation?.pathname
}

/**
 * Validates a form against a schema, then runs `submit` and shows its error.
 * `onLost` gets the error instead when nobody sees the form any more.
 */
export function useForm<T extends z.ZodType>(
  schema: T,
  submit: (
    data: z.output<T>,
    raw: FormData,
    /** Whether the form is still there, see `useIsOpen`. */
    isOpen: () => boolean,
  ) => Promise<void>,
  onLost?: (message: string, data: z.output<T>) => void,
) {
  const isOpen = useIsOpen()
  const [errors, setErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string>()
  const [pending, setPending] = useState(false)
  // The first wrong field had the focus before its error was there, which can be
  // behind the bar at the bottom of a dialog.
  useEffect(() => {
    const field = document.activeElement
    if (field?.matches('[data-slot=dialog-content] [aria-invalid]'))
      field.scrollIntoView({ block: 'nearest' })
  }, [errors])

  async function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const raw = new FormData(form)
    // Browsers report a half-typed or impossible date as empty.
    for (const field of form.querySelectorAll<HTMLInputElement>('[type=date]'))
      if (field.validity.badInput) raw.set(field.name, 'incomplete')
    const result = schema.safeParse(Object.fromEntries(raw))
    setFormError(undefined)
    if (!result.success) {
      const found: FieldErrors = {}
      for (const issue of result.error.issues) {
        found[String(issue.path[0])] ??= issue.message
      }
      setErrors(found)
      const named = form.elements.namedItem(Object.keys(found)[0] ?? '')
      const first = named instanceof RadioNodeList ? named[0] : named
      if (first instanceof HTMLElement) first.focus()
      return
    }
    setErrors({})
    setPending(true)
    try {
      await submit(result.data, raw, () => isOpen(form))
    } catch (error) {
      if (onLost && !isOpen(form)) onLost(errorMessage(error), result.data)
      else setFormError(errorMessage(error))
    }
    setPending(false)
  }

  // POST keeps passwords out of the URL if the form is sent before React loads.
  const form = { onSubmit, method: 'post', noValidate: true } as const
  const clearErrors = () => {
    setErrors({})
    setFormError(undefined)
  }
  return { form, errors, setErrors, formError, clearErrors, pending }
}

export { errorMessage }

/** Better Auth's client returns errors instead of throwing them. `messages` are
 * our own words for some of them, by code, or by status when an error has no
 * code. A function finds them out first. */
export async function unwrap<T>(
  request: Promise<{
    data: T
    error: {
      code?: string | undefined
      message?: string | undefined
      status?: number
    } | null
  }>,
  messages: Record<string, string | (() => Promise<string>)> = {},
) {
  const { data, error } = await request
  if (error) {
    const own = messages[error.code ?? error.status ?? '']
    throw new Error(
      (typeof own === 'function' ? await own() : own) ??
        error.message ??
        'Something went wrong. Please try again.',
    )
  }
  return data
}

type FieldProps = {
  label: ReactNode
  name: string
  error?: string
  hint?: ReactNode
  /** Shown at the other end of the label's line. */
  action?: ReactNode
}

/** A label and message around an input, which takes its props from `input`. */
export function FieldShell({
  label,
  name,
  error,
  hint,
  action,
  children,
}: FieldProps & {
  children: (input: {
    id: string
    name: string
    'aria-invalid'?: true
    'aria-describedby'?: string
  }) => ReactNode
}) {
  // Not the name: two forms on a page can have fields with the same name.
  const id = useId()
  const messageId = `${id}-message`
  return (
    <div className="grid gap-1.5">
      {action ? (
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <Label htmlFor={id}>{label}</Label>
          {action}
        </div>
      ) : (
        <Label htmlFor={id}>{label}</Label>
      )}
      {children({
        id,
        name,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': error || hint ? messageId : undefined,
      })}
      {(error || hint) && (
        <p
          id={messageId}
          className={
            error
              ? 'text-[15px] leading-[1.45] font-semibold wrap-anywhere text-destructive'
              : 'text-[15px] leading-[1.45] wrap-anywhere text-muted-foreground'
          }
        >
          {error ?? hint}
        </p>
      )}
    </div>
  )
}

export function Field({
  label,
  name,
  error,
  hint,
  ...input
}: ComponentProps<'input'> & FieldProps) {
  return (
    <FieldShell {...{ label, name, error, hint }}>
      {(props) => <Input {...props} {...input} />}
    </FieldShell>
  )
}

export function TextareaField({
  label,
  name,
  error,
  hint,
  action,
  ...textarea
}: ComponentProps<'textarea'> & FieldProps) {
  return (
    <FieldShell {...{ label, name, error, hint, action }}>
      {(props) => <Textarea {...props} {...textarea} />}
    </FieldShell>
  )
}

/** The look of a plain browser menu. Filter bars add `rounded-full`. */
export const nativeSelectClass =
  'h-12 min-w-0 rounded-[14px] border border-input bg-background select-arrow px-3.5 pr-9.5 text-base text-ellipsis disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-2 aria-invalid:border-destructive'

/** A plain browser menu, for public pages, filters and long lists. */
export function NativeSelectField({
  label,
  name,
  error,
  hint,
  ...select
}: ComponentProps<'select'> & FieldProps) {
  return (
    <FieldShell {...{ label, name, error, hint }}>
      {(props) => (
        <select
          {...props}
          className={`w-full ${nativeSelectClass}`}
          {...select}
        />
      )}
    </FieldShell>
  )
}

/**
 * The choice from a list that teammates can change while it is open, with what
 * to say about it below the field.
 */
export function useManagedChoice({
  items,
  saved,
  noun,
  failed,
  error,
  hint,
}: Pick<FieldProps, 'error' | 'hint'> & {
  /** Undefined until the list is there. */
  items?: { id: string; name: string }[]
  /** The choice so far. It can stay, also when it is not in the list. */
  saved?: { id: string; name: string }
  /** What one of them is called, such as "reason". */
  noun: string
  /** Says that the list could not be loaded, if so. */
  failed?: string
}) {
  const [chosen, setChosen] = useState(saved)
  const current = [...(items ?? []), ...(saved ? [saved] : [])].find(
    (item) => item.id === chosen?.id,
  )
  // Someone removed it. It stays chosen, so that nothing is saved without it by
  // accident.
  const gone = items && chosen && !current
  const missing = items ? undefined : failed || `Loading the ${noun}s…`
  return {
    chosen: current ?? chosen,
    gone,
    /** Why the list is not there. */
    missing,
    /** `from` is for a list that is newer than `items`. */
    choose: (id: string, from = items) =>
      setChosen(from?.find((item) => item.id === id)),
    error: gone
      ? `"${chosen.name}" is no longer in the list. Choose another ${noun}.`
      : (!items && failed) || error,
    hint:
      items || failed ? (
        hint
      ) : (
        <>
          {missing} {hint}
        </>
      ),
  }
}

/** A menu of a managed list. The first choice is none of its items. */
export function ManagedSelectField({
  items,
  noun,
  none,
  failed,
  error,
  hint,
  ...select
}: Parameters<typeof useManagedChoice>[0] &
  FieldProps & {
    none: string
  }) {
  const { chosen, gone, missing, choose, ...messages } = useManagedChoice({
    items,
    noun,
    failed,
    error,
    hint,
  })
  return (
    <NativeSelectField
      {...select}
      {...messages}
      value={chosen?.id ?? ''}
      onChange={(event) => choose(event.target.value)}
    >
      <option value="">{none}</option>
      {gone && <option value={chosen?.id}>{chosen?.name}</option>}
      {items?.map((item) => (
        <option key={item.id} value={item.id}>
          {item.name}
        </option>
      ))}
    </NativeSelectField>
  )
}

export function SelectField<T extends string>({
  label,
  name,
  choices,
  onValueChange,
  ...select
}: {
  label: string
  name: string
  choices: Record<T, string>
  value?: T
  defaultValue?: T
  onValueChange?: (value: T) => void
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={name}>{label}</Label>
      <Select
        name={name}
        {...select}
        onValueChange={(value) => onValueChange?.(value as T)}
      >
        <SelectTrigger id={name} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries<string>(choices).map(([value, text]) => (
            <SelectItem key={value} value={value}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

export function FormError({
  children,
  className,
  ref,
  id,
}: Pick<ComponentProps<'p'>, 'children' | 'className' | 'ref' | 'id'>) {
  return (
    <p
      id={id}
      ref={ref}
      role="alert"
      className={cn(
        'text-[15px] font-semibold wrap-anywhere text-destructive empty:hidden',
        className,
      )}
    >
      {children}
    </p>
  )
}

/** Gives Save the focus back, and after a failure scrolls just far enough to show
 * it with the error. */
export function focusAgain(button: HTMLElement, error?: Element | null) {
  button.focus({ preventScroll: true })
  // In the widget, the website around it would scroll too.
  if (!error || window.parent !== window) return
  for (const part of [error, button]) part.scrollIntoView({ block: 'nearest' })
}

/** Room for the focus ring of a button that `focusAgain` scrolls to. */
export const ringRoom = 'scroll-my-2'

export function SubmitButton({
  pending,
  className,
  ...props
}: ComponentProps<typeof Button> & { pending: boolean }) {
  const hydrated = useHydrated()
  const button = useRef<HTMLButtonElement>(null)
  const hadFocus = useRef(false)
  // The browser takes the focus away from a disabled button, but only after this.
  useLayoutEffect(() => {
    if (pending) hadFocus.current = document.activeElement === button.current
    // Nothing else has the focus: only the page or the dialog around it.
    else if (
      button.current &&
      hadFocus.current &&
      document.activeElement?.contains(button.current) &&
      // In the widget, the website around it can have the focus by now.
      (window.parent === window || document.hasFocus())
    ) {
      focusAgain(
        button.current,
        button.current.form?.querySelector('[role=alert]:not(:empty)'),
      )
    }
  }, [pending])
  return (
    <Button
      ref={button}
      type="submit"
      disabled={pending || !hydrated}
      className={cn(ringRoom, className)}
      {...props}
    />
  )
}
