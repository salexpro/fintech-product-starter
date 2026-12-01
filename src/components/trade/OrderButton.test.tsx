import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import {
  ORDER_BUTTON_STATES,
  orderButtonView,
  type OrderButtonState,
} from '~domain/orders/button'

import { OrderButton } from './OrderButton'

const viewOf = (state: OrderButtonState) =>
  orderButtonView(state, { side: 'buy', symbol: 'ACME' })

describe('OrderButton', () => {
  it.each(ORDER_BUTTON_STATES)(
    'shows the label and the reason of the state %s, and no other',
    (state) => {
      const view = viewOf(state)
      const { container } = render(<OrderButton view={view} />)
      const button = screen.getByRole('button')

      expect(container.firstElementChild).toHaveAttribute('data-state', state)
      expect(button).toHaveTextContent(view.label)
      if (state === 'ready') {
        expect(button).toBeEnabled()
        expect(button).not.toHaveAttribute('aria-describedby')
      } else {
        expect(button).toBeDisabled()
        // The reason is tied to the button, so a screen reader reads it too
        expect(button).toHaveAccessibleDescription(view.reason!)
      }
    }
  )

  it('is a submit button, and shows it is busy while the order is on its way', () => {
    render(<OrderButton view={viewOf('submitting')} />)
    const button = screen.getByRole('button')
    expect(button).toHaveAttribute('type', 'submit')
    expect(button).toHaveAttribute('aria-busy', 'true')
  })

  it('offers to load again what failed to load, and only then', async () => {
    const onRetry = vi.fn()
    const { rerender } = render(
      <OrderButton view={viewOf('load_failed')} onRetry={onRetry} />
    )
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledOnce()

    rerender(<OrderButton view={viewOf('loading')} onRetry={onRetry} />)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })
})
