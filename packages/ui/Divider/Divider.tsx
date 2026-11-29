import type { ComponentProps, ReactNode } from 'react'

import { cn } from '../lib/cn'

export interface DividerProps extends Omit<ComponentProps<'div'>, 'children'> {
  orientation?: 'horizontal' | 'vertical'
  /** Short text in the middle of a horizontal divider, such as "or". */
  label?: ReactNode
}

export function Divider({
  orientation = 'horizontal',
  label,
  className,
  ...props
}: DividerProps) {
  if (label && orientation === 'horizontal') {
    return (
      <div
        className={cn(
          'flex items-center gap-3 text-caption text-fg-subtle',
          className
        )}
        {...props}
      >
        <span aria-hidden className="h-px flex-1 bg-border" />
        <span>{label}</span>
        <span aria-hidden className="h-px flex-1 bg-border" />
      </div>
    )
  }

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      className={cn(
        'shrink-0 bg-border',
        orientation === 'horizontal' ? 'h-px w-full' : 'w-px self-stretch',
        className
      )}
      {...props}
    />
  )
}
