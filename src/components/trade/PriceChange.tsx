import { AmountDisplay, cn } from '@acme/ui'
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
 * How far a price moved: "+$1.24 (+0.98%)", or the percent alone where
 * there is little room. The sign says which way. The colour says it again.
 */
export function PriceChange({
  change,
  only,
  className,
}: {
  change: ShownChange
  only?: 'percent'
  className?: string
}) {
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
      ) : (
        <>
          <AmountDisplay
            value={change.amount}
            symbol="$"
            sign="always"
            maxDecimals={2}
          />{' '}
          ({percent})
        </>
      )}
    </span>
  )
}
