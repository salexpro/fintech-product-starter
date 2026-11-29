import type { ComponentProps } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../lib/cn'

export const currencyBadgeVariants = cva(
  'inline-flex shrink-0 items-center rounded-pill border border-border bg-surface-muted font-medium whitespace-nowrap text-fg',
  {
    variants: {
      size: {
        sm: 'gap-1.5 py-0.5 pr-2.5 pl-0.5 text-caption',
        md: 'gap-2 py-1 pr-3 pl-1 text-body-sm',
      },
    },
    defaultVariants: {
      size: 'md',
    },
  }
)

const markVariants = cva(
  'grid shrink-0 place-items-center rounded-pill font-semibold',
  {
    variants: {
      kind: {
        fiat: 'bg-brand text-fg-on-brand',
        stablecoin: 'bg-accent text-fg-on-accent',
        equity: 'bg-surface-inverse text-fg-inverse',
      },
      size: {
        sm: 'size-5 text-[0.625rem]',
        md: 'size-6 text-caption',
      },
    },
    defaultVariants: {
      kind: 'fiat',
      size: 'md',
    },
  }
)

export interface CurrencyBadgeProps
  extends
    Omit<ComponentProps<'span'>, 'children'>,
    VariantProps<typeof currencyBadgeVariants> {
  /** Asset code, such as USD or ACUSD. */
  code: string
  /** Glyph for the round mark. Defaults to the first letter of the code. */
  symbol?: string
  /** Colours the mark by asset type. */
  kind?: 'fiat' | 'stablecoin' | 'equity'
}

/** An asset code with a round mark, for amount fields and balance rows. */
export function CurrencyBadge({
  code,
  symbol,
  kind = 'fiat',
  size,
  className,
  ...props
}: CurrencyBadgeProps) {
  return (
    <span className={cn(currencyBadgeVariants({ size }), className)} {...props}>
      <span aria-hidden className={markVariants({ kind, size })}>
        {symbol ?? code.charAt(0)}
      </span>
      {code}
    </span>
  )
}
