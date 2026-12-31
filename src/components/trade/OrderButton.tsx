'use client'

import { useId } from 'react'

import { Button } from '@acme/ui'
import type { OrderButtonView } from '~domain/orders/button'

/**
 * The button that places an order. Everything it shows comes from one
 * state (orderButtonView in src/domain/orders/button.ts): the label, with
 * how many shares once the order can be placed, and whether it can be
 * pressed. What is wrong with a field is not said here: the form says it
 * under that field, after a press.
 *
 * When what it needs failed to load, it offers to load it again with
 * `onRetry`.
 */
export function OrderButton({
  view,
  onRetry,
  isReasonAbove = false,
}: {
  view: OrderButtonView
  onRetry?: () => void
  /** The page has said the reason already: it is for a screen reader then. */
  isReasonAbove?: boolean
}) {
  const reasonId = useId()
  return (
    <div className="flex flex-col gap-2" data-state={view.state}>
      <Button
        type="submit"
        size="lg"
        fullWidth
        disabled={view.disabled}
        loading={view.state === 'submitting'}
        aria-describedby={view.reason ? reasonId : undefined}
      >
        {view.label}
      </Button>
      {view.reason && (
        <p
          id={reasonId}
          aria-live="polite"
          // A short wait is not worth a line that comes and goes
          className={
            view.busy || isReasonAbove
              ? 'sr-only'
              : 'text-body-sm text-fg-muted'
          }
        >
          {view.reason}
        </p>
      )}
      {view.state === 'load_failed' && onRetry && (
        <Button type="button" variant="outline" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  )
}
