import { AmountDisplay, cn } from '@acme/ui'
import { isZero } from '~components/balances/display'
import { changeBetween } from '~domain/market/change'
import { PRICE_SCALE } from '~domain/money/assets'
import { formatDecimal, parseDecimal } from '~domain/money/decimal'

/** Which way a price went, by what a person is shown of it: in cents. */
export type Direction = 'up' | 'down' | 'level'

export interface ShownChange {
  direction: Direction
  /** Dollars, as a signed decimal string: "-1.2400". */
  amount: string
  /** Percent, as a signed decimal string: "-0.98". */
  percent: string
}

/** The change between two prices, as the API sends them. */
export function changeOf(from: string, to: string): ShownChange {
  const { amount, bps } = changeBetween(
    parseDecimal(from, PRICE_SCALE),
    parseDecimal(to, PRICE_SCALE)
  )
  return {
    direction: amount > 0n ? 'up' : amount < 0n ? 'down' : 'level',
    amount: formatDecimal(amount, PRICE_SCALE),
    // Hundredths of a percent, so two decimals
    percent: formatDecimal(bps, 2),
  }
}

/**
 * How far what somebody holds is from what it has cost them. Null while
 * either is not known, and for a rest so small that it has cost no cent:
 * there is no percent of nothing.
 */
export function gainOnCost({
  cost,
  value,
}: {
  cost: string | null
  value: string | null
}): ShownChange | null {
  return cost === null || value === null || isZero(cost)
    ? null
    : changeOf(cost, value)
}

/** The colour of a line that went this way. */
export const TONE_OF = {
  up: 'positive',
  down: 'negative',
  level: 'brand',
} as const satisfies Record<Direction, string>

const INK_OF: Record<Direction, string> = {
  up: 'text-positive',
  down: 'text-negative',
  level: 'text-fg-muted',
}

/**
 * How far a price moved, or what is held from its cost: "+$1.24 (+0.98%)",
 * or one of the two alone where there is little room. The sign says which
 * way. The colour says it again.
 */
export function PriceChange({
  change,
  only,
  className,
}: {
  change: ShownChange
  only?: 'amount' | 'percent'
  className?: string
}) {
  const amount = (
    <AmountDisplay
      value={change.amount}
      symbol="$"
      sign="always"
      maxDecimals={2}
    />
  )
  const percent = (
    <>
      <AmountDisplay value={change.percent} sign="always" />%
    </>
  )
  return (
    <span
      className={cn(
        'font-medium whitespace-nowrap tabular-nums',
        INK_OF[change.direction],
        className
      )}
    >
      {only === 'percent' ? (
        percent
      ) : only === 'amount' ? (
        amount
      ) : (
        <>
          {amount} ({percent})
        </>
      )}
    </span>
  )
}
