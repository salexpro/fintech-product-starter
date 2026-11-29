import type { ComponentProps, ElementType } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '../lib/cn'

export const typographyVariants = cva('', {
  variants: {
    variant: {
      display: 'text-display',
      h1: 'text-h1',
      h2: 'text-h2',
      h3: 'text-h3',
      h4: 'text-h4',
      'body-lg': 'text-body-lg',
      body: 'text-body',
      'body-sm': 'text-body-sm',
      label: 'text-label',
      caption: 'text-caption',
    },
    tone: {
      default: 'text-fg',
      muted: 'text-fg-muted',
      subtle: 'text-fg-subtle',
      brand: 'text-brand-fg',
      positive: 'text-positive',
      negative: 'text-negative',
      danger: 'text-danger-100',
      inherit: '',
    },
    /** Tabular figures, so digits line up in columns of amounts. */
    numeric: {
      true: 'tabular-nums',
    },
    mono: {
      true: 'font-mono',
    },
    truncate: {
      true: 'truncate',
    },
  },
  defaultVariants: {
    variant: 'body',
    tone: 'default',
  },
})

type Variant = NonNullable<VariantProps<typeof typographyVariants>['variant']>

const defaultElement: Record<Variant, ElementType> = {
  display: 'h1',
  h1: 'h1',
  h2: 'h2',
  h3: 'h3',
  h4: 'h4',
  'body-lg': 'p',
  body: 'p',
  'body-sm': 'p',
  label: 'span',
  caption: 'span',
}

export interface TypographyProps
  extends ComponentProps<'p'>, VariantProps<typeof typographyVariants> {
  /** The element to render. Defaults to the semantic match for the variant. */
  as?: ElementType
}

/**
 * Text in one of the type scale's styles. The variant sets the look and
 * as sets the element, so a section can use an h2 that looks like h3.
 */
export function Typography({
  as,
  variant,
  tone,
  numeric,
  mono,
  truncate,
  className,
  ...props
}: TypographyProps) {
  const Component = as ?? defaultElement[variant ?? 'body']
  return (
    <Component
      className={cn(
        typographyVariants({ variant, tone, numeric, mono, truncate }),
        className
      )}
      {...props}
    />
  )
}
