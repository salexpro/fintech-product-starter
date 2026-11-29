import type { ComponentProps, ReactNode } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react'

import { cn } from '../lib/cn'

export const infoCardVariants = cva(
  'flex flex-col gap-3 rounded-card border p-4 sm:flex-row sm:items-start',
  {
    variants: {
      tone: {
        neutral: 'border-border bg-surface-muted [&_[data-icon]]:text-fg-muted',
        info: 'border-transparent bg-info-10 [&_[data-icon]]:text-info-100',
        success:
          'border-transparent bg-success-10 [&_[data-icon]]:text-success-100',
        warning:
          'border-transparent bg-warning-10 [&_[data-icon]]:text-warning-100',
        danger:
          'border-transparent bg-danger-10 [&_[data-icon]]:text-danger-100',
      },
    },
    defaultVariants: {
      tone: 'info',
    },
  }
)

type Tone = NonNullable<VariantProps<typeof infoCardVariants>['tone']>

const defaultIcons: Record<Tone, ReactNode> = {
  neutral: <Info />,
  info: <Info />,
  success: <CircleCheck />,
  warning: <TriangleAlert />,
  danger: <CircleAlert />,
}

export interface InfoCardProps
  extends
    Omit<ComponentProps<'div'>, 'title'>,
    VariantProps<typeof infoCardVariants> {
  title?: ReactNode
  /** Replaces the tone's icon. Pass null for none. */
  icon?: ReactNode | null
  /** A button or link on the right. */
  action?: ReactNode
}

/** A callout that explains something about the page: a notice, not a toast. */
export function InfoCard({
  tone,
  title,
  icon,
  action,
  className,
  children,
  ...props
}: InfoCardProps) {
  const shownIcon = icon === undefined ? defaultIcons[tone ?? 'info'] : icon

  return (
    <div className={cn(infoCardVariants({ tone }), className)} {...props}>
      <div className="flex min-w-0 flex-1 gap-3">
        {shownIcon && (
          <span
            data-icon
            aria-hidden
            className="mt-0.5 shrink-0 [&_svg]:size-5"
          >
            {shownIcon}
          </span>
        )}
        <div className="flex min-w-0 flex-col gap-0.5">
          {title && <p className="text-label text-fg">{title}</p>}
          {children && (
            <div className="text-body-sm text-fg-muted">{children}</div>
          )}
        </div>
      </div>
      {action && <div className="shrink-0 sm:self-center">{action}</div>}
    </div>
  )
}
