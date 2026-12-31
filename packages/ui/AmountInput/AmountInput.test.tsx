import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'

import { Field } from '../Field'
import { formatAmountInput } from '../lib/amount'
import { LiveRegion } from '../LiveRegion'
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

  it.each([
    ['1950.000000', '1,950.00'],
    ['1950.100000', '1,950.10'],
    ['1950.123400', '1,950.1234'],
    ['1950.000001', '1,950.000001'],
    ['1000', '1,000'],
  ])('writes a balance of %s as the line under it does', async (has, shown) => {
    render(<Harness currency="ACUSD" maxDecimals={6} available={has} />)
    await userEvent.click(screen.getByRole('button', { name: 'Max' }))
    expect(field()).toHaveValue(shown)
  })

  it('fills in less than the balance where not all of it may move now', async () => {
    render(<Harness available="2500.00" maxAmount="942.745" />)
    expect(screen.getByText('2,500.00 USD')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Max' }))
    expect(field()).toHaveValue('942.74')
  })

  it('disables Max when there is nothing available, or nothing may move now', () => {
    const { rerender } = render(<Harness available="0.00" />)
    expect(screen.getByRole('button', { name: 'Max' })).toBeDisabled()
    rerender(<Harness available="2500.00" maxAmount="0.00" />)
    expect(screen.getByRole('button', { name: 'Max' })).toBeDisabled()
    rerender(<Harness available="2500.00" maxAmount="0.01" />)
    expect(screen.getByRole('button', { name: 'Max' })).toBeEnabled()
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

describe('AmountInput, typing a comma or a point', () => {
  it.each([
    ['10,50', 2, '10.50', '10.50'],
    ['10.50', 2, '10.50', '10.50'],
    // A mark before three digits stands between groups
    ['1,500.00', 2, '1,500.00', '1500.00'],
    ['1.500,00', 2, '1,500.00', '1500.00'],
    ['1,234.56', 6, '1,234.56', '1234.56'],
    ['1.234,56', 6, '1,234.56', '1234.56'],
    // Where it can be two amounts, the marks of en-US decide
    ['1,500', 6, '1,500', '1500'],
    ['1.500', 6, '1.500', '1.500'],
  ])(
    'typing %j with %i decimals shows %j and reports %j',
    async (keys, decimals, shown, value) => {
      const onValue = vi.fn()
      render(<Harness maxDecimals={decimals} onValue={onValue} />)
      await userEvent.type(field(), keys)
      expect(field()).toHaveValue(shown)
      expect(onValue).toHaveBeenLastCalledWith(value)
    }
  )

  it('stays as strict with a paste: 1,500 typed is an amount, and pasted is refused', async () => {
    const onPasteRefused = vi.fn()
    render(<Harness onPasteRefused={onPasteRefused} />)
    await userEvent.type(field(), '1,500')
    expect(field()).toHaveValue('1,500')
    field().setSelectionRange(0, 5)
    await userEvent.paste('1,700')
    expect(field()).toHaveValue('1,500')
    expect(onPasteRefused).toHaveBeenCalledWith('ambiguous', '1,700')
  })

  it('takes back a key with Backspace, and reads what is left again', async () => {
    render(<Harness />)
    await userEvent.type(field(), '1,500{Backspace}')
    expect(field()).toHaveValue('1.50')
    await userEvent.keyboard('5')
    expect(field()).toHaveValue('1,505')
  })

  it('leaves the marks alone once the person has left the field', async () => {
    const onValue = vi.fn()
    render(<Harness onValue={onValue} />)
    await userEvent.type(field(), '10.50')
    await userEvent.tab()
    onValue.mockClear()
    // One zero too many, later, is not ten thousand dollars
    await userEvent.type(field(), '0')
    expect(field()).toHaveValue('10.50')
    expect(onValue).not.toHaveBeenCalled()
  })

  it('takes the point of Max, and of a value from the form, for what it is', async () => {
    render(<Harness available="913.46" />)
    await userEvent.click(screen.getByRole('button', { name: 'Max' }))
    await userEvent.keyboard('9')
    expect(field()).toHaveValue('913.46')
  })

  it('stops at a typed mark when the asset has no decimals', async () => {
    const onValue = vi.fn()
    render(<Harness maxDecimals={0} onValue={onValue} />)
    await userEvent.type(field(), '10,5')
    expect(field()).toHaveValue('10.')
    expect(onValue).toHaveBeenLastCalledWith('10.')
    await userEvent.tab()
    expect(field()).toHaveValue('10')
    expect(onValue).toHaveBeenLastCalledWith('10')
  })

  it('refuses a digit typed into a full fraction instead of cutting one', async () => {
    const onValue = vi.fn()
    render(<Harness initial="0.99" onValue={onValue} />)
    const input = field()
    await userEvent.type(input, '1', {
      initialSelectionStart: 3,
      initialSelectionEnd: 3,
    })
    expect(input).toHaveValue('0.99')
    expect(onValue).not.toHaveBeenCalled()
    expect(input.selectionStart).toBe(3)
  })

  it('keeps the caret after a mark typed between digits', async () => {
    const onValue = vi.fn()
    render(<Harness initial="1234" onValue={onValue} />)
    const input = field()
    // Caret after "1,2", then a comma: the value becomes 12.34
    await userEvent.type(input, ',', {
      initialSelectionStart: 3,
      initialSelectionEnd: 3,
    })
    expect(input).toHaveValue('12.34')
    expect(onValue).toHaveBeenLastCalledWith('12.34')
    expect(input.selectionStart).toBe(3)
  })

  it('joins the digits when the point is deleted', async () => {
    const onValue = vi.fn()
    render(<Harness initial="10.50" onValue={onValue} />)
    const input = field()
    await userEvent.type(input, '{Backspace}', {
      initialSelectionStart: 3,
      initialSelectionEnd: 3,
    })
    expect(input).toHaveValue('1,050')
    expect(onValue).toHaveBeenLastCalledWith('1050')
  })

  it('drops a trailing point on blur and still calls onBlur', async () => {
    const onValue = vi.fn()
    const onBlur = vi.fn()
    render(<Harness onValue={onValue} onBlur={onBlur} />)
    await userEvent.type(field(), '12,')
    expect(onValue).toHaveBeenLastCalledWith('12.')
    await userEvent.tab()
    expect(onValue).toHaveBeenLastCalledWith('12')
    expect(field()).toHaveValue('12')
    expect(onBlur).toHaveBeenCalledOnce()
  })
})

describe('AmountInput, saying how it read a mark', () => {
  const announced = () => screen.getByRole('status').textContent

  it.each([
    ['1,500', 2, undefined, '1,500.00 USD'],
    ['1.500', 2, undefined, '1,500.00 USD'],
    ['1,500', 6, undefined, '1,500.00 USD'],
    // Written so that nobody can read a thousand and some in it
    ['1.234', 6, undefined, '1.234000 USD'],
    ['1.500,00', 2, 'de-DE', '1.500,00 USD'],
    ['1,234', 6, 'de-DE', '1,234000 USD'],
  ])(
    'after %j with %i decimals in %s, says %j under the field and out loud',
    async (keys, maxDecimals, locale, reading) => {
      render(
        <LiveRegion>
          <Harness maxDecimals={maxDecimals} locale={locale} />
        </LiveRegion>
      )
      await userEvent.type(field(), keys)
      expect(screen.getByText(reading).parentElement).toHaveTextContent(
        `Read as ${reading}`
      )
      expect(field()).toHaveAccessibleDescription(`Read as ${reading}`)
      expect(announced()).toBe(`Read as ${reading}.`)
    }
  )

  it.each(['1500.00', '12,5', '12.50', '0.99'])(
    'says nothing after %j, which reads one way',
    async (keys) => {
      render(<Harness maxDecimals={6} />)
      await userEvent.type(field(), keys)
      expect(screen.queryByText(/Read as/)).toBeNull()
      expect(field()).not.toHaveAttribute('aria-describedby')
    }
  )

  it('keeps saying it as the amount changes, and stops when there is another', async () => {
    render(<Harness available="25.00" />)
    await userEvent.type(field(), '1,500')
    await userEvent.tab()
    expect(screen.getByText('1,500.00 USD')).toBeInTheDocument()
    // Into the middle: 1|2,500
    await userEvent.type(field(), '2', {
      initialSelectionStart: 1,
      initialSelectionEnd: 1,
    })
    expect(screen.getByText('12,500.00 USD')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Max' }))
    expect(field()).toHaveValue('25.00')
    expect(screen.queryByText(/Read as/)).toBeNull()
  })

  it('adds to the description of the Field around it', async () => {
    render(
      <Field label="Amount" hint="At most $5,000.00.">
        <Harness aria-label={undefined} />
      </Field>
    )
    await userEvent.type(field(), '1,500')
    expect(field()).toHaveAccessibleDescription(
      'At most $5,000.00. Read as 1,500.00 USD'
    )
  })
})

describe('AmountInput, edited anywhere', () => {
  /** The amount a person reads on screen, by the marks of the locale. */
  const readOnScreen = (locale: string) => {
    const text = field().value
    return locale === 'de-DE'
      ? text.replaceAll('.', '').replace(',', '.')
      : text.replaceAll(',', '')
  }

  it('always shows the amount it reports, whatever is typed and deleted, wherever the caret is', async () => {
    const step = fc.record({
      key: fc.constantFrom(
        ...['0', '1', '5', '9', ',', '.', '{Backspace}', '{Delete}']
      ),
      // Mostly at the end, as people type
      at: fc.option(fc.nat(12)),
    })
    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { minLength: 4, maxLength: 14 }),
        fc.constantFrom('en-US', 'de-DE'),
        fc.constantFrom(2, 6),
        async (steps, locale, maxDecimals) => {
          const reported = { value: '' }
          render(
            <Harness
              locale={locale}
              maxDecimals={maxDecimals}
              onValue={(value) => {
                reported.value = value
              }}
            />
          )
          const user = userEvent.setup()
          await user.click(field())
          for (const { key, at } of steps) {
            const { length } = field().value
            const caret = at === null || at > length ? length : at
            field().setSelectionRange(caret, caret)
            await user.keyboard(key)
            expect(readOnScreen(locale)).toBe(reported.value)
            expect(field()).toHaveValue(
              formatAmountInput(reported.value, locale)
            )
          }
          cleanup()
        }
      ),
      { numRuns: 60 }
    )
  }, 60_000)
})

describe('AmountInput, pasting', () => {
  it.each([
    '1.234,56',
    '1,234.56',
    '1 234,56',
    '1\u00a0234,56',
    '1\u202f234,56',
    "1'234.56",
    '€ 1.234,56',
  ])('reads a pasted %j as 1234.56', async (text) => {
    const onValue = vi.fn()
    render(<Harness onValue={onValue} />)
    field().focus()
    await userEvent.paste(text)
    expect(field()).toHaveValue('1,234.56')
    expect(onValue).toHaveBeenLastCalledWith('1234.56')
  })

  it.each([
    ['1,234', 2],
    ['1.234', 2],
    ['1,234', 6],
    ['1.234', 6],
    ['1,234', 0],
  ])(
    'refuses a pasted %j with %i decimals, which could be read two ways',
    async (text, decimals) => {
      const onValue = vi.fn()
      const onPasteRefused = vi.fn()
      render(
        <Harness
          maxDecimals={decimals}
          onValue={onValue}
          onPasteRefused={onPasteRefused}
        />
      )
      field().focus()
      await userEvent.paste(text)
      expect(field()).toHaveValue('')
      expect(onValue).not.toHaveBeenCalled()
      expect(onPasteRefused).toHaveBeenCalledWith('ambiguous', text)
    }
  )

  it('keeps the value when a paste over it is refused', async () => {
    const onValue = vi.fn()
    const onPasteRefused = vi.fn()
    render(
      <Harness
        initial="250"
        onValue={onValue}
        onPasteRefused={onPasteRefused}
      />
    )
    const input = field()
    input.focus()
    input.setSelectionRange(0, 3)
    await userEvent.paste('1e3')
    expect(input).toHaveValue('250')
    expect(onValue).not.toHaveBeenCalled()
    expect(onPasteRefused).toHaveBeenCalledWith('invalid', '1e3')
  })

  it.each(['$22.3K', '1.2M', '99¢', '50 cents'])(
    'refuses a pasted %j, which has a word for a size or a part',
    async (text) => {
      const onValue = vi.fn()
      const onPasteRefused = vi.fn()
      render(<Harness onValue={onValue} onPasteRefused={onPasteRefused} />)
      field().focus()
      await userEvent.paste(text)
      expect(field()).toHaveValue('')
      expect(onValue).not.toHaveBeenCalled()
      expect(onPasteRefused).toHaveBeenCalledWith('invalid', text)
    }
  )

  it("reads a paste marked with the field's own asset code", async () => {
    const onValue = vi.fn()
    render(<Harness currency="ACUSD" maxDecimals={6} onValue={onValue} />)
    field().focus()
    await userEvent.paste('480.50 ACUSD')
    expect(onValue).toHaveBeenLastCalledWith('480.50')
  })

  it('cuts the decimals of a paste to the asset', async () => {
    const onValue = vi.fn()
    render(<Harness maxDecimals={0} onValue={onValue} />)
    field().focus()
    await userEvent.paste('10,5')
    expect(field()).toHaveValue('10')
    expect(onValue).toHaveBeenLastCalledWith('10')
  })

  it('takes digits pasted into part of the value, and nothing else', async () => {
    const onValue = vi.fn()
    const onPasteRefused = vi.fn()
    render(
      <Harness initial="12" onValue={onValue} onPasteRefused={onPasteRefused} />
    )
    const input = field()
    input.focus()
    input.setSelectionRange(2, 2)
    await userEvent.paste('34')
    expect(input).toHaveValue('1,234')
    expect(onValue).toHaveBeenLastCalledWith('1234')
    await userEvent.paste('5,6')
    expect(input).toHaveValue('1,234')
    expect(onPasteRefused).toHaveBeenCalledWith('partial', '5,6')
  })
})

// user-event fires a native beforeinput with the inputType and the
// selection about to be replaced, as a browser does, then the input event
describe('AmountInput, replacing a selection', () => {
  /** Renders the field with `initial`, focused, with `start` to `end` selected. */
  function select(initial: string, start: number, end?: number, props = {}) {
    const onValue = vi.fn()
    const onPasteRefused = vi.fn()
    render(
      <Harness
        initial={initial}
        onValue={onValue}
        onPasteRefused={onPasteRefused}
        {...props}
      />
    )
    const input = field()
    input.focus()
    input.setSelectionRange(start, end ?? input.value.length)
    return { input, onValue, onPasteRefused }
  }

  it('reads a paste over the whole value that starts like it', async () => {
    const { input, onValue } = select('10.50', 0)
    await userEvent.paste('1.234,56')
    expect(input).toHaveValue('1,234.56')
    expect(onValue).toHaveBeenLastCalledWith('1234.56')
  })

  it.each([
    ['1.234,56', '1,234.56'],
    ['1,234.56', '1,234.56'],
    ['1.284,56', '1,284.56'],
    ['1\u202f239,56', '1,239.56'],
  ])(
    'reads %j pasted over 1,234.56, which shares its start and end',
    async (text, shown) => {
      const { input, onPasteRefused } = select('1234.56', 0)
      expect(input).toHaveValue('1,234.56')
      await userEvent.paste(text)
      expect(onPasteRefused).not.toHaveBeenCalled()
      expect(input).toHaveValue(shown)
    }
  )

  it('reports the value of a paste over the whole value', async () => {
    const { onValue } = select('1234.56', 0)
    await userEvent.paste('1.284,56')
    expect(onValue).toHaveBeenLastCalledWith('1284.56')
  })

  it('refuses an ambiguous paste over the whole value as ambiguous', async () => {
    const { input, onValue, onPasteRefused } = select('10.50', 0)
    await userEvent.paste('1,234')
    expect(input).toHaveValue('10.50')
    expect(onValue).not.toHaveBeenCalled()
    expect(onPasteRefused).toHaveBeenCalledWith('ambiguous', '1,234')
  })

  it('takes only digits pasted over part of the value', async () => {
    // "0.5" selected in "10.50"
    const digits = select('10.50', 1, 4)
    await userEvent.paste('99')
    expect(digits.input).toHaveValue('1,990')
    expect(digits.onValue).toHaveBeenLastCalledWith('1990')
  })

  it('refuses a mark pasted over part of the value as partial', async () => {
    const { input, onValue, onPasteRefused } = select('10.50', 1, 4)
    await userEvent.paste('9,9')
    expect(input).toHaveValue('10.50')
    expect(onValue).not.toHaveBeenCalled()
    expect(onPasteRefused).toHaveBeenCalledWith('partial', '9,9')
  })

  it('types over a whole value that starts with the typed digit', async () => {
    const { input, onValue } = select('11', 0)
    await userEvent.keyboard('1')
    expect(input).toHaveValue('1')
    expect(onValue).toHaveBeenLastCalledWith('1')
  })

  it('types over a selection that starts with the typed digit', async () => {
    // "234" selected in "1,234.56"
    const { input, onValue } = select('1234.56', 2, 5)
    await userEvent.keyboard('2')
    expect(input).toHaveValue('12.56')
    expect(onValue).toHaveBeenLastCalledWith('12.56')
  })

  it('reads a comma typed over a digit as the decimal point', async () => {
    // ",2" selected in "1,234"
    const { input, onValue } = select('1234', 1, 3)
    await userEvent.keyboard(',')
    expect(input).toHaveValue('1.34')
    expect(onValue).toHaveBeenLastCalledWith('1.34')
  })

  it('deletes a selection', async () => {
    const { input, onValue } = select('1234.56', 1, 5)
    await userEvent.keyboard('{Backspace}')
    expect(input).toHaveValue('1.56')
    expect(onValue).toHaveBeenLastCalledWith('1.56')
  })
})

describe('AmountInput, deleting next to a group mark', () => {
  it.each<[string, string, number, string, string, string]>([
    // Delete with the caret before the mark takes the digit after it
    ['1234', 'en-US', 1, '{Delete}', '134', '134'],
    ['1234567', 'de-DE', 1, '{Delete}', '134.567', '134567'],
    ['12345', 'pt-PT', 2, '{Delete}', '1245', '1245'],
    // Backspace with the caret after the mark takes the digit before it
    ['1234', 'en-US', 2, '{Backspace}', '234', '234'],
    ['1234567', 'de-DE', 6, '{Backspace}', '123.567', '123567'],
    ['12345', 'pt-PT', 3, '{Backspace}', '1345', '1345'],
  ])(
    '%j in %s with the caret at %i: %s gives %j',
    async (initial, locale, at, key, shown, value) => {
      const onValue = vi.fn()
      render(<Harness initial={initial} locale={locale} onValue={onValue} />)
      const input = field()
      await userEvent.type(input, key, {
        initialSelectionStart: at,
        initialSelectionEnd: at,
      })
      expect(input).toHaveValue(shown)
      expect(onValue).toHaveBeenLastCalledWith(value)
    }
  )

  it('keeps the caret where the digit was', async () => {
    render(<Harness initial="1234" />)
    const input = field()
    await userEvent.type(input, '{Delete}', {
      initialSelectionStart: 1,
      initialSelectionEnd: 1,
    })
    expect(input.selectionStart).toBe(1)
    await userEvent.keyboard('{Delete}')
    expect(input).toHaveValue('14')
  })

  it('does nothing when only a mark is selected', async () => {
    const onValue = vi.fn()
    render(<Harness initial="1234" onValue={onValue} />)
    const input = field()
    await userEvent.type(input, '{Delete}', {
      initialSelectionStart: 1,
      initialSelectionEnd: 2,
    })
    expect(input).toHaveValue('1,234')
    expect(onValue).not.toHaveBeenCalled()
  })
})

// Without beforeinput the field compares the texts around the caret
describe('AmountInput, where no beforeinput fires', () => {
  it('reads a character added at the end', () => {
    const onValue = vi.fn()
    render(<Harness initial="10" onValue={onValue} />)
    fireEvent.change(field(), { target: { value: '10,' } })
    expect(onValue).toHaveBeenLastCalledWith('10.')
    expect(field()).toHaveValue('10.')
  })

  it('leaves the value when only a group mark was removed', () => {
    const onValue = vi.fn()
    render(<Harness initial="1234" onValue={onValue} />)
    const input = field()
    input.focus()
    input.setSelectionRange(1, 1)
    // The key is not known, so neither digit is the one to remove
    fireEvent.change(input, { target: { value: '1234' } })
    expect(onValue).not.toHaveBeenCalled()
    expect(input).toHaveValue('1,234')
  })

  it('reads text put into an empty field', () => {
    const onValue = vi.fn()
    render(<Harness onValue={onValue} />)
    fireEvent.change(field(), { target: { value: '1.234,56' } })
    expect(onValue).toHaveBeenLastCalledWith('1234.56')
  })

  // The comparison sees "1" kept and ".234,56" put in after it
  it('reads a replaced value that starts like the old one', () => {
    const onValue = vi.fn()
    render(<Harness initial="10.50" onValue={onValue} />)
    fireEvent.change(field(), { target: { value: '1.234,56' } })
    expect(onValue).toHaveBeenLastCalledWith('1234.56')
    expect(field()).toHaveValue('1,234.56')
  })

  it('reads decimals added after its own group marks', () => {
    const onValue = vi.fn()
    render(<Harness initial="1234" onValue={onValue} />)
    fireEvent.change(field(), { target: { value: '1,234.50' } })
    expect(onValue).toHaveBeenLastCalledWith('1234.50')
  })

  it('still refuses a text that reads two ways', () => {
    const onValue = vi.fn()
    const onPasteRefused = vi.fn()
    render(
      <Harness
        initial="10.50"
        onValue={onValue}
        onPasteRefused={onPasteRefused}
      />
    )
    fireEvent.change(field(), { target: { value: '1,234' } })
    expect(onValue).not.toHaveBeenCalled()
    expect(onPasteRefused).toHaveBeenCalledWith('ambiguous', '1,234')
    expect(field()).toHaveValue('10.50')
  })

  it('still refuses a text that is not an amount', () => {
    const onValue = vi.fn()
    render(<Harness initial="1234" onValue={onValue} />)
    fireEvent.change(field(), { target: { value: '1.5,234' } })
    expect(onValue).not.toHaveBeenCalled()
    expect(field()).toHaveValue('1,234')
  })
})

describe('AmountInput with a value it did not make', () => {
  it.each<[string, number, string, string, number]>([
    // Typed before the point of ".5": the caret stays after the 1
    ['.5', 0, '1', '1.5', 1],
    // After leading zeros, which are dropped
    ['0012.5', 4, '9', '129.5', 3],
    // After the point
    ['.5', 1, '2', '0.25', 3],
    // Into decimals the asset does not have room for, which are cut
    ['01.2345', 3, '9', '1.92', 3],
    // At the end of a grouped value
    ['1,234.5', 7, '6', '1234.56', 8],
  ])(
    'in %j at %i, typing %j gives %j with the caret at %i',
    async (initial, at, key, value, caret) => {
      const onValue = vi.fn()
      render(<Harness initial={initial} onValue={onValue} />)
      const input = field()
      await userEvent.type(input, key, {
        initialSelectionStart: at,
        initialSelectionEnd: at,
      })
      expect(onValue).toHaveBeenLastCalledWith(value)
      expect(input.selectionStart).toBe(caret)
    }
  )

  it('keeps typing where the caret is', async () => {
    const onValue = vi.fn()
    render(<Harness initial=".5" onValue={onValue} />)
    await userEvent.type(field(), '12', {
      initialSelectionStart: 0,
      initialSelectionEnd: 0,
    })
    expect(onValue).toHaveBeenLastCalledWith('12.5')
    expect(field()).toHaveValue('12.5')
  })

  it('shows it as given and reads the text anew on the next edit', async () => {
    const onValue = vi.fn()
    render(<Harness initial="1,234.5" onValue={onValue} />)
    expect(field()).toHaveValue('1,234.5')
    await userEvent.type(field(), '6')
    expect(onValue).toHaveBeenLastCalledWith('1234.56')
    expect(field()).toHaveValue('1,234.56')
  })
})

describe('AmountInput in another locale', () => {
  it('shows the value and the balance in the locale', () => {
    render(<Harness locale="de-DE" initial="1234567.89" available="2500.759" />)
    expect(field()).toHaveValue('1.234.567,89')
    expect(screen.getByText('2.500,759 USD')).toBeInTheDocument()
  })

  it('reads a typed point before one digit as the decimal mark, and reports a plain value', async () => {
    const onValue = vi.fn()
    render(<Harness locale="de-DE" onValue={onValue} />)
    await userEvent.type(field(), '1234.5')
    expect(field()).toHaveValue('1.234,5')
    expect(onValue).toHaveBeenLastCalledWith('1234.5')
  })

  it('keeps the caret in place when a digit regroups the value', async () => {
    render(<Harness locale="de-DE" initial="1234" />)
    const input = field()
    expect(input).toHaveValue('1.234')
    await userEvent.type(input, '9', {
      initialSelectionStart: 2,
      initialSelectionEnd: 2,
    })
    expect(input).toHaveValue('19.234')
    expect(input.selectionStart).toBe(2)
  })

  it('groups as the locale does', async () => {
    const onValue = vi.fn()
    render(<Harness locale="pt-PT" onValue={onValue} />)
    await userEvent.type(field(), '1234,5')
    // Portuguese groups from five digits, with a no-break space
    expect(field()).toHaveValue('1234,5')
    await userEvent.type(field(), '0', {
      initialSelectionStart: 0,
      initialSelectionEnd: 0,
    })
    expect(field()).toHaveValue('1234,5')
    await userEvent.type(field(), '9', {
      initialSelectionStart: 0,
      initialSelectionEnd: 0,
    })
    expect(field()).toHaveValue('91\u00a0234,5')
    expect(onValue).toHaveBeenLastCalledWith('91234.5')
  })
})
