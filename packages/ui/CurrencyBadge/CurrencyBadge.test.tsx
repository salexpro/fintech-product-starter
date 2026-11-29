import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { CurrencyBadge } from './CurrencyBadge'

describe('CurrencyBadge', () => {
  it('names the asset by its code and hides the mark from readers', () => {
    render(<CurrencyBadge code="USD" symbol="$" data-testid="badge" />)
    const badge = screen.getByTestId('badge')
    expect(badge).toHaveTextContent('$USD')
    expect(screen.getByText('$')).toHaveAttribute('aria-hidden', 'true')
  })

  it('falls back to the first letter of the code for the mark', () => {
    render(<CurrencyBadge code="ACUSD" kind="stablecoin" />)
    expect(screen.getByText('A')).toHaveAttribute('aria-hidden', 'true')
  })
})
