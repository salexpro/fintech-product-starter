import type { ComponentProps } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../lib/cn'

export const cardVariants = cva('flex flex-col rounded-card text-fg', {
  variants: {
    variant: {
      default: 'border border-border bg-surface shadow-card',
      muted: 'bg-surface-muted',
      outline: 'border border-border',
    },
    padding: {
      none: '',
      sm: 'gap-3 p-4',
      md: 'gap-4 p-4 sm:p-6',
    },
  },
  defaultVariants: {
    variant: 'default',
    padding: 'md',
  },
})

export interface CardProps
  extends ComponentProps<'div'>, VariantProps<typeof cardVariants> {}

export function Card({ className, variant, padding, ...props }: CardProps) {
  return (
    <div
      className={cn(cardVariants({ variant, padding }), className)}
      {...props}
    />
  )
}

export function CardHeader({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('flex flex-col gap-1', className)} {...props} />
}

export interface CardTitleProps extends ComponentProps<'h3'> {
  /** Heading level. Pick the one that follows the heading above the card. */
  as?: 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
}

export function CardTitle({
  as: Heading = 'h3',
  className,
  children,
  ...props
}: CardTitleProps) {
  return (
    <Heading className={cn('text-h4 text-fg', className)} {...props}>
      {children}
    </Heading>
  )
}

export function CardDescription({ className, ...props }: ComponentProps<'p'>) {
  return (
    <p className={cn('text-body-sm text-fg-muted', className)} {...props} />
  )
}

export function CardContent({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('flex flex-col gap-3', className)} {...props} />
}

export function CardFooter({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('flex flex-wrap items-center gap-3', className)}
      {...props}
    />
  )
}
