import type { ComponentProps } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../lib/cn'

export const assetMarkVariants = cva(
  'grid shrink-0 place-items-center rounded-pill font-semibold select-none',
  {
    variants: {
      kind: {
        fiat: 'bg-brand text-fg-on-brand',
        stablecoin: 'bg-accent text-fg-on-accent',
        equity: 'bg-surface-inverse text-fg-inverse',
      },
      size: {
        sm: 'size-6 text-caption',
        md: 'size-9 text-body-sm',
        lg: 'size-11 text-body',
      },
    },
    defaultVariants: { kind: 'fiat', size: 'md' },
  }
)

export interface AssetMarkProps
  extends
    Omit<ComponentProps<'span'>, 'children'>,
    VariantProps<typeof assetMarkVariants> {
  /** Asset code, such as USD or ACUSD. */
  code: string
  /** Glyph for the mark. Defaults to the first letter of the code. */
  symbol?: string
}

/**
 * The round mark of an asset, for a row that writes its name beside it.
 * It is hidden from a screen reader for that reason. Where the code
 * stands alone, such as in an amount field, use CurrencyBadge.
 */
export function AssetMark({
  code,
  symbol,
  kind,
  size,
  className,
  ...props
}: AssetMarkProps) {
  return (
    <span
      aria-hidden
      className={cn(assetMarkVariants({ kind, size }), className)}
      {...props}
    >
      {symbol ?? code.charAt(0)}
    </span>
  )
}
