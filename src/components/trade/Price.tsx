import type { ComponentProps } from 'react'

import { AmountDisplay } from '@acme/ui'
import { PRICE_SCALE } from '~domain/money/assets'

/**
 * A price per share, in dollars, always with every decimal of the price
 * scale: $128.4000, never $128.40 one moment and $128.4567 the next. A
 * quote that refreshes then keeps its width, and a limit such as
 * $10.0001 is never shown rounded. One rule for every price on screen.
 */
export function Price({
  value,
  ...props
}: { value: string } & Omit<
  ComponentProps<typeof AmountDisplay>,
  'value' | 'symbol' | 'currency' | 'minDecimals' | 'maxDecimals'
>) {
  return (
    <AmountDisplay
      value={value}
      symbol="$"
      minDecimals={PRICE_SCALE}
      maxDecimals={PRICE_SCALE}
      {...props}
    />
  )
}
