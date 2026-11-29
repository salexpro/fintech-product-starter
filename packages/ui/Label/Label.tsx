import type { ComponentProps } from 'react'

import { cn } from '../lib/cn'

export interface LabelProps extends ComponentProps<'label'> {
  /** Adds a required marker. Also set required on the control itself. */
  required?: boolean
}

export function Label({ required, className, children, ...props }: LabelProps) {
  return (
    <label
      className={cn(
        'inline-flex items-center gap-1 text-label text-fg select-none',
        className
      )}
      {...props}
    >
      {children}
      {required && (
        <span aria-hidden className="text-danger-100">
          *
        </span>
      )}
    </label>
  )
}
