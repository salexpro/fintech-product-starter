import type { ComponentProps } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import {
  formatAmount,
  formatCompactAmount,
  MINUS_SIGN,
  type FormattedAmount,
} from '../lib/amount'
import { cn } from '../lib/cn'

export const amountDisplayVariants = cva('whitespace-nowrap tabular-nums', {
  variants: {
    size: {
      sm: 'text-body-sm',
      md: 'text-body',
      lg: 'text-h3',
      xl: 'text-h1',
    },
    tone: {
      default: '',
      positive: 'text-positive',
      negative: 'text-negative',
    },
  },
  defaultVariants: {
    tone: 'default',
  },
})

export interface AmountDisplayProps
  extends
    Omit<ComponentProps<'span'>, 'children'>,
    Pick<VariantProps<typeof amountDisplayVariants>, 'size'> {
  /** The amount as a plain decimal string from the API, such as "-173.50". */
  value: string
  /** Asset code. Written after the number when there is no symbol. */
  currency?: string
  /** Symbol written before the number, such as "$". */
  symbol?: string
  /** Fewest decimals shown. Defaults to 2. */
  minDecimals?: number
  /** Most decimals shown; the rest is rounded half up. Defaults to all. */
  maxDecimals?: number
  /**
   * `negative` (default) marks losses only, `always` also marks gains
   * with a plus, and `never` shows the magnitude alone.
   */
  sign?: 'negative' | 'always' | 'never'
  /** Colours gains and losses with the money tokens. */
  colored?: boolean
  /** Short form such as $22.3K. The full value goes in the title. */
  compact?: boolean
}

function signText(
  amount: FormattedAmount,
  mode: NonNullable<AmountDisplayProps['sign']>
) {
  if (mode === 'never' || amount.sign === 0) return ''
  if (amount.sign < 0) return MINUS_SIGN
  return mode === 'always' ? '+' : ''
}

function compose(
  amount: FormattedAmount,
  mode: NonNullable<AmountDisplayProps['sign']>,
  symbol?: string,
  currency?: string
) {
  const text = `${signText(amount, mode)}${symbol ?? ''}${amount.digits}`
  return !symbol && currency ? `${text} ${currency}` : text
}

/**
 * An amount for people to read. It groups the digits of a decimal
 * string without turning it into a number, writes losses with a true
 * minus sign and never shows a signed zero. A value that is not a plain
 * decimal is shown as given.
 */
export function AmountDisplay({
  value,
  currency,
  symbol,
  minDecimals = 2,
  maxDecimals,
  sign = 'negative',
  colored = false,
  compact = false,
  size,
  className,
  title,
  ...props
}: AmountDisplayProps) {
  const full = formatAmount(value, { minDecimals, maxDecimals })
  if (!full) {
    return (
      <span
        className={cn(amountDisplayVariants({ size }), className)}
        title={title}
        {...props}
      >
        {value}
      </span>
    )
  }

  const shown = (compact && formatCompactAmount(value)) || full
  const tone =
    colored && shown.sign !== 0
      ? shown.sign > 0
        ? 'positive'
        : 'negative'
      : 'default'

  return (
    <span
      className={cn(amountDisplayVariants({ size, tone }), className)}
      title={
        title ?? (compact ? compose(full, sign, symbol, currency) : undefined)
      }
      {...props}
    >
      {compose(shown, sign, symbol, currency)}
    </span>
  )
}
