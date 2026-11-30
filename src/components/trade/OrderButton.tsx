'use client'

import { useId } from 'react'

import { Button } from '@acme/ui'
import type { OrderButtonView } from '~domain/orders/button'

/**
 * The button that places an order. Everything it shows comes from one
 * state (orderButtonView in src/domain/orders/button.ts): the label,
 * whether it can be pressed and the sentence under it, so a live
 * button never sits next to a reason it should be off.
 */
export function OrderButton({ view }: { view: OrderButtonView }) {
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
          className="text-center text-body-sm text-fg-muted"
        >
          {view.reason}
        </p>
      )}
    </div>
  )
}
