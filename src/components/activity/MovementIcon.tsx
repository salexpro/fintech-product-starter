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
 * The icon in front of a movement. It is beside the words and the sign that
 * say the same, so a screen reader does not hear it.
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
        'grid shrink-0 place-items-center [&_svg]:size-5',
        direction === 'in' ? 'text-brand-fg' : 'text-fg-muted',
        className
      )}
    >
      <Icon />
    </span>
  )
}
