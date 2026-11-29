import type { ComponentProps, ReactNode } from 'react'
import { Inbox } from 'lucide-react'

import { cn } from '../lib/cn'

export interface EmptyStateProps extends Omit<ComponentProps<'div'>, 'title'> {
  title: ReactNode
  description?: ReactNode
  /** Replaces the default icon. Pass null for none. */
  icon?: ReactNode | null
  /** A button or link that helps fill the space. */
  action?: ReactNode
}

/** Says why a space is empty and what to do next. */
export function EmptyState({
  title,
  description,
  icon,
  action,
  className,
  ...props
}: EmptyStateProps) {
  const shownIcon = icon === undefined ? <Inbox /> : icon

  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-3 px-4 py-8 text-center',
        className
      )}
      {...props}
    >
      {shownIcon && (
        <span
          aria-hidden
          className="grid size-10 place-items-center rounded-pill bg-surface-muted text-fg-subtle [&_svg]:size-5"
        >
          {shownIcon}
        </span>
      )}
      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-label text-fg">{title}</p>
        {description && (
          <p className="text-body-sm text-fg-muted">{description}</p>
        )}
      </div>
      {action}
    </div>
  )
}
