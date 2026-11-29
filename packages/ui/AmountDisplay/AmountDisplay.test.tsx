import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { AmountDisplay } from './AmountDisplay'

const minus = '−'

describe('AmountDisplay', () => {
  it('groups digits and pads to two decimals', () => {
    render(<AmountDisplay value="1234567.5" symbol="$" />)
    expect(screen.getByText('$1,234,567.50')).toBeInTheDocument()
  })

  it('writes a loss with a true minus sign before the symbol', () => {
    render(<AmountDisplay value="-173.50" symbol="$" />)
    const amount = screen.getByText(`${minus}$173.50`)
    expect(amount.textContent).not.toContain('-')
  })

  it('never shows a signed zero', () => {
    render(
      <>
        <AmountDisplay value="-0.00" symbol="$" data-testid="zero" />
        <AmountDisplay
          value="-0.001"
          currency="ACUSD"
          maxDecimals={2}
          sign="always"
          data-testid="rounded"
        />
      </>
    )
    expect(screen.getByTestId('zero')).toHaveTextContent(/^\$0\.00$/)
    expect(screen.getByTestId('rounded')).toHaveTextContent(/^0\.00 ACUSD$/)
  })

  it('marks gains only when asked', () => {
    render(
      <>
        <AmountDisplay value="5" symbol="$" data-testid="plain" />
        <AmountDisplay value="5" symbol="$" sign="always" data-testid="plus" />
        <AmountDisplay value="-5" symbol="$" sign="never" data-testid="none" />
      </>
    )
    expect(screen.getByTestId('plain')).toHaveTextContent(/^\$5\.00$/)
    expect(screen.getByTestId('plus')).toHaveTextContent(/^\+\$5\.00$/)
    expect(screen.getByTestId('none')).toHaveTextContent(/^\$5\.00$/)
  })

  it('writes the code after an asset that has no symbol', () => {
    render(<AmountDisplay value="1.234567" currency="ACUSD" />)
    expect(screen.getByText('1.234567 ACUSD')).toBeInTheDocument()
  })

  it('colours gains and losses, and leaves zero alone', () => {
    render(
      <>
        <AmountDisplay value="10" colored data-testid="gain" />
        <AmountDisplay value="-10" colored data-testid="loss" />
        <AmountDisplay value="0" colored data-testid="zero" />
        <AmountDisplay value="-10" data-testid="plain" />
      </>
    )
    expect(screen.getByTestId('gain').className).toContain('text-positive')
    expect(screen.getByTestId('loss').className).toContain('text-negative')
    expect(screen.getByTestId('zero').className).not.toMatch(
      /positive|negative/
    )
    expect(screen.getByTestId('plain').className).not.toContain('text-negative')
  })

  it('shows a compact form with the full value in the title', () => {
    render(<AmountDisplay value="-43945.48" symbol="$" compact />)
    const amount = screen.getByText(`${minus}$43.9K`)
    expect(amount).toHaveAttribute('title', `${minus}$43,945.48`)
  })

  it('keeps every digit of a value past the float range', () => {
    render(
      <AmountDisplay value="123456789012345678901234.567891" currency="ACUSD" />
    )
    expect(
      screen.getByText('123,456,789,012,345,678,901,234.567891 ACUSD')
    ).toBeInTheDocument()
  })

  it('shows text that is not a decimal as given', () => {
    render(<AmountDisplay value="n/a" symbol="$" />)
    expect(screen.getByText('n/a')).toBeInTheDocument()
  })
})
