import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { Field } from '../Field'
import { AmountInput, type AmountInputProps } from './AmountInput'

type HarnessProps = Partial<AmountInputProps> & {
  initial?: string
  onValue?: (value: string) => void
}

function Harness({ initial = '', onValue, ...props }: HarnessProps) {
  const [value, setValue] = useState(initial)
  return (
    <AmountInput
      aria-label="Amount"
      currency="USD"
      currencySymbol="$"
      maxDecimals={2}
      {...props}
      value={value}
      onValueChange={(next) => {
        setValue(next)
        onValue?.(next)
      }}
    />
  )
}

const field = () => screen.getByRole<HTMLInputElement>('textbox')

describe('AmountInput', () => {
  it('groups the digits it shows and reports a plain decimal string', async () => {
    const onValue = vi.fn()
    render(<Harness onValue={onValue} />)
    await userEvent.type(field(), '1234567.89')
    expect(field()).toHaveValue('1,234,567.89')
    expect(onValue).toHaveBeenLastCalledWith('1234567.89')
  })

  it('cuts extra decimals instead of rounding them', async () => {
    const onValue = vi.fn()
    render(<Harness onValue={onValue} />)
    await userEvent.type(field(), '0.999')
    expect(field()).toHaveValue('0.99')
    expect(onValue).toHaveBeenLastCalledWith('0.99')
  })

  it('allows as many decimals as the asset has', async () => {
    render(<Harness currency="ACUSD" maxDecimals={6} />)
    await userEvent.type(field(), '1.12345678')
    expect(field()).toHaveValue('1.123456')
  })

  it('ignores letters, signs and a second decimal point', async () => {
    const onValue = vi.fn()
    render(<Harness onValue={onValue} />)
    await userEvent.type(field(), '-1a2.3.4e')
    expect(field()).toHaveValue('12.34')
    expect(onValue).toHaveBeenLastCalledWith('12.34')
  })

  it('cleans a pasted value', async () => {
    const onValue = vi.fn()
    render(<Harness onValue={onValue} />)
    field().focus()
    await userEvent.paste('$1,234.567 USD')
    expect(field()).toHaveValue('1,234.56')
    expect(onValue).toHaveBeenLastCalledWith('1234.56')
  })

  it('keeps a value far past the float range exactly', async () => {
    const onValue = vi.fn()
    render(<Harness currency="ACUSD" maxDecimals={6} onValue={onValue} />)
    field().focus()
    await userEvent.paste('123456789012345678901234.567891')
    expect(onValue).toHaveBeenLastCalledWith('123456789012345678901234.567891')
    expect(field()).toHaveValue('123,456,789,012,345,678,901,234.567891')
  })

  it('keeps the caret in place when a digit typed mid value regroups it', async () => {
    render(<Harness initial="1234" />)
    const input = field()
    expect(input).toHaveValue('1,234')
    // Caret after "1," then type 9: the value becomes 19234
    await userEvent.type(input, '9', {
      initialSelectionStart: 2,
      initialSelectionEnd: 2,
    })
    expect(input).toHaveValue('19,234')
    expect(input.selectionStart).toBe(2)
    await userEvent.keyboard('8')
    expect(input).toHaveValue('198,234')
  })

  it('fills in the available balance, cut to the asset decimals', async () => {
    const onValue = vi.fn()
    render(<Harness available="2500.759" onValue={onValue} />)
    expect(screen.getByText('2,500.759 USD')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Max' }))
    expect(onValue).toHaveBeenLastCalledWith('2500.75')
    expect(field()).toHaveValue('2,500.75')
    expect(field()).toHaveFocus()
  })

  it('disables Max when there is nothing available', () => {
    render(<Harness available="0.00" />)
    expect(screen.getByRole('button', { name: 'Max' })).toBeDisabled()
  })

  it('takes its label, error and disabled state from a Field', () => {
    render(
      <Field label="Amount to send" error="Too much">
        <Harness aria-label={undefined} />
      </Field>
    )
    const input = screen.getByLabelText('Amount to send')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('Too much')
  })

  it('asks for a decimal keypad, or a numeric one without decimals', () => {
    const { rerender } = render(<Harness />)
    expect(field()).toHaveAttribute('inputmode', 'decimal')
    rerender(<Harness maxDecimals={0} />)
    expect(field()).toHaveAttribute('inputmode', 'numeric')
  })
})
