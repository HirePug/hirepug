import type * as React from 'react'
import { cva } from 'class-variance-authority'
import type { VariantProps } from 'class-variance-authority'
import { cn } from 'cn'
import { Slot } from 'radix-ui'

// Pill buttons from the redesign: 48px by default, 44px for quieter ones.
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-full font-semibold whitespace-nowrap transition-colors disabled:pointer-events-none aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[18px]",
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground hover:bg-link disabled:bg-idle disabled:text-muted-foreground',
        destructive:
          'bg-destructive text-destructive-foreground hover:bg-destructive/90 disabled:bg-[#f0dcc0] disabled:text-[#6b5140]',
        'destructive-outline':
          'border border-destructive bg-background text-destructive hover:bg-destructive/5 disabled:opacity-50',
        outline:
          'border border-input bg-background text-foreground hover:bg-tint disabled:opacity-50',
        secondary:
          'bg-tint-strong text-link hover:bg-[#c9e0f8] disabled:bg-idle disabled:text-muted-foreground',
        ghost: 'text-foreground hover:bg-tint disabled:opacity-50',
        link: 'text-link hover:text-primary disabled:opacity-50',
      },
      size: {
        default: 'h-12 px-5 has-[>svg]:pr-[22px] has-[>svg]:pl-[18px]',
        sm: 'h-11 px-[18px] has-[>svg]:pl-3.5',
        xs: "h-8 gap-1 px-3 text-sm [&_svg:not([class*='size-'])]:size-3.5",
        lg: 'h-12 px-6',
        icon: 'size-11',
        'icon-xs': "size-7 [&_svg:not([class*='size-'])]:size-3.5",
        'icon-sm': 'size-9',
        'icon-lg': 'size-12',
      },
    },
    compoundVariants: [
      // A link button has no box around it.
      { variant: 'link', className: 'h-auto min-h-11 px-0 has-[>svg]:px-0' },
    ],
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : 'button'

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
