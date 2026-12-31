import type { ReactNode } from 'react'

import { cn, type StatusPillStatus } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { When } from '~components/app/When'

/** Where something stands, in the kit's states and the flow's words. */
export interface Standing {
  status: StatusPillStatus
  label: string
}

/** The ink of a state, as its pill has it. */
const INK: Record<StatusPillStatus, string> = {
  pending: 'text-fg-muted',
  processing: 'text-info-100',
  settled: 'text-success-100',
  failed: 'text-danger-100',
  held: 'text-warning-100',
  review: 'text-warning-100',
  cancelled: 'text-fg-muted',
}

/**
 * A movement in a narrow column: what, with whom, and the amount. It says
 * when, and where something is not simply done it says that instead. Give
 * `standing` only then.
 */
export function CompactRow({
  href,
  icon,
  title,
  detail,
  at,
  amount,
  standing,
}: {
  href: string
  icon: ReactNode
  title: ReactNode
  detail: ReactNode
  /** An ISO string. */
  at: string
  amount: ReactNode
  standing: Standing | null
}) {
  return (
    <Link
      inMenu
      href={href}
      className="flex h-15 items-center gap-3 border-t border-border px-4 outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-6"
    >
      {/* As wide as the mark of a share, so the words of all rows line up */}
      <span className="grid w-9 shrink-0 place-items-center">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-label text-fg">{title}</span>
        <span className="flex min-w-0 text-caption text-fg-muted">
          <span className="truncate">{detail}</span>
          <span className="shrink-0">
            &nbsp;·{' '}
            {standing ? (
              <span className={cn('font-medium', INK[standing.status])}>
                {standing.label}
              </span>
            ) : (
              <When at={at} />
            )}
          </span>
        </span>
      </span>
      <span className="shrink-0 text-label text-fg">{amount}</span>
    </Link>
  )
}
