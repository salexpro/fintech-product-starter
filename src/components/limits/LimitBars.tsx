import { cn, ProgressBar } from '@acme/ui'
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
  inline = false,
}: {
  kind: TransferKind
  limits: Pick<Limits, TransferKind>
  /** On one line each, in a card that is wide enough: bars under bars. */
  inline?: boolean
}) {
  return (
    <ul className={cn('flex flex-col gap-4', inline && 'sm:gap-3')}>
      {(['day', 'month'] as const).map((window) => {
        const use = {
          limit: dollarsOf(limits[kind][window].limit),
          used: dollarsOf(limits[kind][window].used),
        }
        const label = `${MOVED[kind]} ${WINDOW_WORDS[window]}`
        const percent = percentUsed(use.used, use.limit)
        return (
          <li
            key={window}
            className={cn(
              'flex flex-col gap-2',
              inline &&
                'sm:grid sm:grid-cols-[var(--fact,9.5rem)_minmax(0,1fr)_12.5rem] sm:items-center sm:gap-3'
            )}
          >
            <div
              className={cn(
                // Under each other on a phone, where only the shorter would fit
                'flex flex-col text-body-sm sm:flex-row sm:items-baseline sm:justify-between sm:gap-4',
                inline && 'sm:contents'
              )}
            >
              <span className="text-fg-muted">{label}</span>
              <span
                className={cn(
                  'text-fg tabular-nums',
                  inline && 'sm:order-last sm:text-right'
                )}
              >
                {usedOfLimit(use)}
              </span>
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
