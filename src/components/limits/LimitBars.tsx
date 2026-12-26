import { ProgressBar } from '@acme/ui'
import { usedOfLimit } from '~domain/limits/copy'
import type { LimitWindow } from '~domain/limits/levels'
import type { TransferKind } from '~domain/transfers/transfer'

import type { Limits } from './limits-query'
import { dollarsOf } from './use-room'

const WINDOW_WORDS: Record<LimitWindow, string> = {
  day: 'in 24 hours',
  month: 'in 30 days',
}

const MOVED: Record<TransferKind, string> = {
  withdrawal: 'Sent',
  deposit: 'Deposited',
}

/** How full a bar is, from 0 to 100. A little used is never nothing. */
export function percentUsed(used: bigint, limit: bigint): number {
  if (used === 0n) return 0
  return Math.max(1, Number((used * 100n) / limit))
}

/** The limits of one kind, each with a bar and its numbers. */
export function LimitBars({
  kind,
  limits,
}: {
  kind: TransferKind
  limits: Pick<Limits, TransferKind>
}) {
  return (
    <ul className="flex flex-col gap-4">
      {(['day', 'month'] as const).map((window) => {
        const use = {
          limit: dollarsOf(limits[kind][window].limit),
          used: dollarsOf(limits[kind][window].used),
        }
        const label = `${MOVED[kind]} ${WINDOW_WORDS[window]}`
        const percent = percentUsed(use.used, use.limit)
        return (
          <li key={window} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-body-sm">
              <span className="text-fg-muted">{label}</span>
              <span className="text-fg tabular-nums">{usedOfLimit(use)}</span>
            </div>
            {/* The numbers above say the same */}
            <ProgressBar
              aria-hidden
              aria-label={label}
              value={percent}
              tone={percent >= 100 ? 'warning' : 'brand'}
            />
          </li>
        )
      })}
    </ul>
  )
}
