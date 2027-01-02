import type * as React from 'react'
import { cn } from 'cn'
import { XIcon } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'

import { takeDoubleClick } from '#/components/click-beside.ts'
import { Button } from '#/components/ui/button.tsx'

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        'fixed inset-0 z-50 bg-overlay data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0',
        className,
      )}
      {...props}
    />
  )
}

/** One that fades out is closed already. */
const hasOpenQuestion = () =>
  document.querySelector('[role=alertdialog][data-state=open]') !== null

/** For Escape while a question fades out: Radix still gives the question the key. */
function closeTopDialog() {
  if (hasOpenQuestion()) return
  const closes = document.querySelectorAll<HTMLElement>(
    '[data-slot=dialog-content][data-state=open] [data-slot=dialog-close]',
  )
  ;[...closes].at(-1)?.click()
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  overlayClassName,
  onEscapeKeyDown,
  onInteractOutside,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
  overlayClassName?: string
}) {
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay ref={takeDoubleClick} className={overlayClassName} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          'fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-2.5 rounded-[20px] bg-background p-7 transition-none duration-200 outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 sm:max-w-[480px]',
          className,
        )}
        onEscapeKeyDown={(event) => {
          // Radix gives a question over this the key a moment after it shows.
          if (hasOpenQuestion()) event.preventDefault()
          else onEscapeKeyDown?.(event)
        }}
        onInteractOutside={(event) => {
          // Closing a message leaves the dialog open.
          if (
            event.target instanceof Element &&
            event.target.closest('[data-sonner-toaster]')
          )
            event.preventDefault()
          onInteractOutside?.(event)
        }}
        // Radix would take the focus back from a message too, but it then selects
        // all the text of a field. Here the cursor stays where it was.
        onBlur={({ currentTarget, target, relatedTarget }) => {
          if (
            currentTarget.contains(target) &&
            relatedTarget?.closest('[data-sonner-toaster]')
          )
            target.focus({ preventScroll: true })
        }}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            // Radix moves the focus here from the first field without scrolling. Not
            // for a mouse, which would then let go beside it.
            onFocus={({ currentTarget }) => {
              if (currentTarget.matches(':focus-visible'))
                currentTarget.scrollIntoView({ block: 'nearest' })
            }}
            className="absolute top-5 right-5 grid size-11 place-items-center rounded-full opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            <XIcon />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex flex-col gap-2.5 text-left', className)}
      {...props}
    />
  )
}

/** For a dialog with fields to type in and a `DialogBottom`. What gets the focus
 * then scrolls to above the bar, with up to four lines of its error, and far enough
 * down to show its label. */
const fieldsAboveBottom =
  'max-h-[90svh] scroll-pt-8 scroll-pb-(--bottom-room) overflow-y-auto pb-0 [&_[aria-invalid]]:scroll-mb-28'

/** Tells the dialog how tall the bar is, with room for an outline and for the
 * padding below a line that someone types. Not more: the browser also scrolls to
 * keep that line out of it. */
function keepBottomRoom(bar: HTMLElement | null) {
  const dialog = bar?.closest<HTMLElement>('[data-slot=dialog-content]')
  if (!bar || !dialog) return
  const observer = new ResizeObserver(() =>
    dialog.style.setProperty('--bottom-room', `${bar.offsetHeight + 16}px`),
  )
  observer.observe(bar)
  // Of a text box, the browser shows only the line with the cursor.
  const showWhole = ({ key, target }: KeyboardEvent) => {
    if (key === 'Tab' && target instanceof HTMLTextAreaElement)
      target.scrollIntoView({ block: 'nearest' })
  }
  dialog.addEventListener('keyup', showWhole)
  return () => {
    observer.disconnect()
    dialog.removeEventListener('keyup', showWhole)
  }
}

/** Around the error and the footer of a dialog that can scroll, so that they stay
 * in sight. The dialog itself needs `pb-0`, or `fieldsAboveBottom`. */
function DialogBottom({ children }: React.ComponentProps<'div'>) {
  return (
    // As wide as the dialog, with its padding below. The line tells that there can
    // be more behind it, and the shadow hides a last line of that below. The
    // margin is because this is in sight already, in the room kept for it.
    <div
      ref={keepBottomRoom}
      className="sticky bottom-0 -mx-7 grid gap-4 border-t border-input bg-background px-7 pt-3 pb-7 shadow-[0_1px_var(--background)] [&_*]:-scroll-mb-(--bottom-room)"
    >
      {children}
    </div>
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<'div'> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn('flex flex-wrap justify-between gap-3 pt-3.5', className)}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        'font-heading text-2xl leading-tight font-bold tracking-[-0.015em]',
        className,
      )}
      {...props}
    />
  )
}

/** For the title of a step in a dialog, which gets the focus when the step opens.
 * From there, Shift+Tab would leave the dialog, which it cannot. */
const stepTitle = {
  tabIndex: -1,
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Tab' || !event.shiftKey) return
    event.preventDefault()
    const buttons = event.currentTarget
      .closest('[role=dialog]')
      ?.querySelectorAll('button')
    buttons?.[buttons.length - 1]?.focus()
  },
}

/** For the buttons of a dialog with steps, which change in place. The second click
 * of a double click must not press what is there by then. */
const ignoreSecondClick = (event: React.MouseEvent) => {
  if (event.detail > 1) event.preventDefault()
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('leading-normal text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogBottom,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  closeTopDialog,
  fieldsAboveBottom,
  ignoreSecondClick,
  stepTitle,
}
