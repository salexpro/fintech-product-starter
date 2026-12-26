import {
  ArrowDownLeft,
  ArrowUpRight,
  Repeat,
  type LucideIcon,
} from 'lucide-react'

import { cn } from '@acme/ui'

/** Which way the money went: in, out, or from one asset to another. */
export type MovementDirection = 'in' | 'out' | 'swap'

const ICON_OF: Record<MovementDirection, LucideIcon> = {
  in: ArrowDownLeft,
  out: ArrowUpRight,
  swap: Repeat,
}

/**
 * The round icon in front of a movement. It is beside the words and the
 * sign that say the same, so a screen reader does not hear it.
 */
export function MovementIcon({
  direction,
  className,
}: {
  direction: MovementDirection
  className?: string
}) {
  const Icon = ICON_OF[direction]
  return (
    <span
      aria-hidden
      className={cn(
        'grid size-9 shrink-0 place-items-center rounded-pill [&_svg]:size-4.5',
        direction === 'in'
          ? 'bg-brand-subtle text-brand-fg'
          : 'bg-surface-muted text-fg-muted',
        className
      )}
    >
      <Icon />
    </span>
  )
}
