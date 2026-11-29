import type { ComponentProps, ReactNode } from 'react'

import { cn } from '../lib/cn'

/** A description list of InfoRows, such as transfer details. */
export function InfoList({ className, ...props }: ComponentProps<'dl'>) {
  return <dl className={cn('flex flex-col gap-3', className)} {...props} />
}

export interface InfoRowProps extends Omit<ComponentProps<'div'>, 'children'> {
  label: ReactNode
  value: ReactNode
  /** Bolder row for totals. */
  emphasis?: boolean
  /** Tabular figures, for amounts. */
  numeric?: boolean
}

/** A label and value on one line. Use inside an InfoList. */
export function InfoRow({
  label,
  value,
  emphasis = false,
  numeric = false,
  className,
  ...props
}: InfoRowProps) {
  return (
    <div
      className={cn(
        'flex items-baseline justify-between gap-4 text-body-sm',
        emphasis && 'border-t border-border pt-3',
        className
      )}
      {...props}
    >
      <dt className={cn('text-fg-muted', emphasis && 'text-label text-fg')}>
        {label}
      </dt>
      <dd
        className={cn(
          'min-w-0 text-right text-fg',
          emphasis && 'text-label',
          numeric && 'tabular-nums'
        )}
      >
        {value}
      </dd>
    </div>
  )
}
