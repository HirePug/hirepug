import { useQueryClient } from '@tanstack/react-query'
import type { QueryKey } from '@tanstack/react-query'
import { useRef } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { toast } from 'sonner'
import { errorMessage } from '#/components/form.tsx'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '#/components/ui/alert-dialog.tsx'
import { Button } from '#/components/ui/button.tsx'
import { isOverLimit } from '#/lib/email-limit.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { isRefusal } from '#/lib/jobs.ts'

/**
 * Runs a change, then reloads the affected data and reports the outcome.
 * Returns whether it worked.
 */
export function useAction(queryKey: QueryKey) {
  const queryClient = useQueryClient()
  // Reload first, so the message never appears next to outdated data.
  const reload = () => queryClient.invalidateQueries({ queryKey })
  return async <T,>(
    change: () => Promise<T>,
    message: string | ((result: T) => string),
  ) => {
    try {
      const result = await change()
      await reload()
      toast.success(typeof message === 'string' ? message : message(result))
      return true
    } catch (error) {
      await reload()
      toast.error(errorMessage(error))
      return false
    }
  }
}

/**
 * For forms that go away once the role of the viewer has changed: waits for a
 * change, and if it is refused for that reason, shows the message on the page
 * and reloads. Also reloads after a refusal because of the daily limit on emails,
 * before the form says so: the page shows how many are left.
 */
export function useRefusalToast() {
  const queryClient = useQueryClient()
  return <T,>(change: Promise<T>) =>
    change.catch(async (error: unknown) => {
      if (isRefusal(errorMessage(error))) {
        toast.error(errorMessage(error))
        void queryClient.invalidateQueries({ queryKey: jobsKey })
      } else if (isOverLimit(errorMessage(error))) {
        await queryClient.invalidateQueries({ queryKey: jobsKey })
      }
      throw error
    })
}

export function ConfirmButton({
  label,
  ariaLabel,
  title,
  description,
  children,
  onConfirm,
}: {
  label: string
  ariaLabel: string
  title: string
  description: string
  children?: ReactNode
  onConfirm: () => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          ref={trigger}
          variant="ghost"
          size="sm"
          className="px-3.5 text-muted-foreground"
          aria-label={ariaLabel}
        >
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          // The button was in view when the dialog opened. Radix would scroll to
          // it, away from a note that floats over the page.
          event.preventDefault()
          trigger.current?.focus({ preventScroll: true })
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {children}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            {label}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function CopyButton({
  text,
  what = 'link',
  ...button
}: ComponentProps<typeof Button> & { text: string; what?: string }) {
  async function copy() {
    // Browsers only allow copying for us over HTTPS.
    if (!window.isSecureContext) {
      window.prompt(`Copy this ${what}:`, text)
      return
    }
    try {
      await navigator.clipboard.writeText(text)
      toast.success(`Copied the ${what}`)
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }
  return (
    <Button {...button} onClick={copy}>
      Copy {what}
    </Button>
  )
}
