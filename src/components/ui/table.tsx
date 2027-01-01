'use client'

import * as React from 'react'
import { cn } from 'cn'
import { showFocused } from '#/components/page.tsx'

/** With an `aria-label`, the keyboard can scroll it when it is too wide. */
function Table({
  className,
  'aria-label': label,
  ...props
}: React.ComponentProps<'table'>) {
  const box = React.useRef<HTMLDivElement>(null)
  const table = React.useRef<HTMLTableElement>(null)
  const [scrolls, setScrolls] = React.useState(false)
  React.useEffect(() => {
    if (!label || !box.current || !table.current) return
    const { current: outer } = box
    const observer = new ResizeObserver(() =>
      setScrolls(outer.scrollWidth > outer.clientWidth),
    )
    observer.observe(outer)
    observer.observe(table.current)
    return () => observer.disconnect()
  }, [label])
  return (
    <div
      ref={box}
      data-slot="table-container"
      // The room is for the focus ring of what is at the edges.
      className="relative -m-1.5 scroll-px-1.5 overflow-x-auto p-1.5"
      // Only after Tab. A menu that a click has opened gives the focus back too.
      onFocus={(event) => {
        if (document.documentElement.matches('[data-tabbing]'))
          showFocused(event)
      }}
      {...(scrolls && { role: 'region', 'aria-label': label, tabIndex: 0 })}
    >
      <table
        ref={table}
        data-slot="table"
        aria-label={label}
        className={cn('w-full caption-bottom text-base', className)}
        {...props}
      />
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<'thead'>) {
  return (
    <thead
      data-slot="table-header"
      className={cn(
        '[&_tr]:border-b-[1.5px] [&_tr]:border-foreground [&_tr]:hover:bg-transparent',
        className,
      )}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<'tbody'>) {
  return (
    <tbody data-slot="table-body" className={cn('', className)} {...props} />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<'tfoot'>) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        'border-t bg-tint font-medium [&>tr]:last:border-b-0',
        className,
      )}
      {...props}
    />
  )
}

function TableRow({ className, ...props }: React.ComponentProps<'tr'>) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        'border-b border-border transition-colors hover:bg-tint/60 has-aria-expanded:bg-tint data-[state=selected]:bg-tint',
        className,
      )}
      {...props}
    />
  )
}

function TableHead({ className, ...props }: React.ComponentProps<'th'>) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        'h-11 pr-3 text-left align-middle text-[15px] font-semibold whitespace-nowrap text-foreground [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]',
        className,
      )}
      {...props}
    />
  )
}

function TableCell({ className, ...props }: React.ComponentProps<'td'>) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        'py-3 pr-3 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]',
        className,
      )}
      {...props}
    />
  )
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<'caption'>) {
  return (
    <caption
      data-slot="table-caption"
      className={cn('mt-4 text-sm text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}
