import type { ComponentProps } from 'react'

import { cn, formatAmount } from '@acme/ui'

/**
 * The one large amount of a screen, in dollars, with its cents set back:
 * a person reads the dollars first. A screen reader hears one amount.
 */
export function MoneyFigure({
  value,
  className,
  ...props
}: { value: string } & Omit<ComponentProps<'span'>, 'children'>) {
  const amount = formatAmount(value, { minDecimals: 2, maxDecimals: 2 })
  if (!amount) return <span className={className}>{value}</span>
  const [whole, cents] = amount.digits.split('.')
  return (
    <span className={cn('whitespace-nowrap', className)} {...props}>
      <span className="sr-only">{`$${amount.digits}`}</span>
      <span aria-hidden>
        ${whole}
        <span className="text-fg-subtle">.{cents}</span>
      </span>
    </span>
  )
}
