'use client'

import type { ComponentProps, ReactNode } from 'react'
import * as RadioGroupPrimitive from '@radix-ui/react-radio-group'

import { cn } from '../lib/cn'

/** A group of RadioCards. Arrow keys move between them. */
export function RadioCardGroup({
  className,
  ...props
}: ComponentProps<typeof RadioGroupPrimitive.Root>) {
  return (
    <RadioGroupPrimitive.Root
      className={cn('grid gap-3', className)}
      {...props}
    />
  )
}

export interface RadioCardProps extends Omit<
  ComponentProps<typeof RadioGroupPrimitive.Item>,
  'title'
> {
  title: ReactNode
  description?: ReactNode
  icon?: ReactNode
  /** Extra content on the right, such as a fee or an arrival time. */
  aside?: ReactNode
}

/** A selectable card for choices that need more than a label. */
export function RadioCard({
  title,
  description,
  icon,
  aside,
  className,
  ...props
}: RadioCardProps) {
  return (
    <RadioGroupPrimitive.Item
      className={cn(
        'group flex w-full cursor-pointer items-start gap-3 rounded-control border border-border bg-surface p-4 text-left',
        'transition-[border-color,background-color,box-shadow] duration-(--duration-fast) ease-standard',
        'outline-none hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
        'data-[state=checked]:border-brand data-[state=checked]:bg-brand-subtle data-[state=checked]:shadow-[inset_0_0_0_1px_var(--color-brand)]',
        'closed:cursor-not-allowed closed:opacity-50',
        className
      )}
      {...props}
    >
      {icon && (
        <span className="mt-0.5 shrink-0 text-fg-muted group-data-[state=checked]:text-brand-fg [&_svg]:size-5">
          {icon}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-label text-fg">{title}</span>
        {description && (
          <span className="text-body-sm text-fg-muted">{description}</span>
        )}
      </span>
      {aside && (
        <span className="shrink-0 text-body-sm text-fg-muted">{aside}</span>
      )}
      <span
        aria-hidden
        className="mt-0.5 grid size-4.5 shrink-0 place-items-center rounded-pill border border-border-strong bg-surface group-data-[state=checked]:border-brand"
      >
        <RadioGroupPrimitive.Indicator className="size-2.5 rounded-pill bg-brand forced-colors:bg-[CanvasText]" />
      </span>
    </RadioGroupPrimitive.Item>
  )
}
