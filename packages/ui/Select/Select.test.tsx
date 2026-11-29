import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { Field } from '../Field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './Select'

// Radix asks the browser for these, and the test DOM does not have them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

function Currency(props: Partial<React.ComponentProps<typeof Select>>) {
  return (
    <Field label="Currency">
      <Select defaultValue="usd" {...props}>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="usd">US dollar</SelectItem>
          <SelectItem value="acusd">Acme dollar</SelectItem>
        </SelectContent>
      </Select>
    </Field>
  )
}

// The trigger is hidden from the accessibility tree while the list is
// open, so it is found by its place in the DOM
const trigger = () => document.querySelector('button[role="combobox"]')!

describe('Select', () => {
  it('is labelled by its Field and can be reached with Tab', () => {
    render(<Currency />)
    expect(screen.getByRole('combobox', { name: 'Currency' })).toBe(trigger())
    expect(trigger()).not.toHaveAttribute('tabindex', '-1')
  })

  it('takes the trigger out of the tab order while the list is open', async () => {
    render(<Currency />)
    await userEvent.click(trigger())
    await screen.findByRole('listbox')
    expect(trigger()).toHaveAttribute('tabindex', '-1')
  })

  it('puts the trigger back, focused, when the list closes', async () => {
    const onValueChange = vi.fn()
    render(<Currency onValueChange={onValueChange} />)
    await userEvent.click(trigger())
    await userEvent.click(
      await screen.findByRole('option', { name: 'Acme dollar' })
    )

    expect(onValueChange).toHaveBeenCalledWith('acusd')
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())
    expect(trigger()).not.toHaveAttribute('tabindex', '-1')
    await waitFor(() => expect(trigger()).toHaveFocus())
  })

  it('is required from the Select or from its Field', () => {
    render(
      <>
        <Select required>
          <SelectTrigger aria-label="Currency">
            <SelectValue />
          </SelectTrigger>
        </Select>
        <Field label="Country" required>
          <Select>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
          </Select>
        </Field>
      </>
    )
    expect(screen.getByRole('combobox', { name: 'Currency' })).toHaveAttribute(
      'aria-required',
      'true'
    )
    expect(screen.getByRole('combobox', { name: /Country/ })).toHaveAttribute(
      'aria-required',
      'true'
    )
  })

  it('follows a list that starts open', async () => {
    render(<Currency defaultOpen />)
    await screen.findByRole('listbox')
    expect(trigger()).toHaveAttribute('tabindex', '-1')
  })

  it('follows a list whose state the caller holds, and reports changes', async () => {
    const onOpenChange = vi.fn()
    const { rerender } = render(
      <Currency open={false} onOpenChange={onOpenChange} />
    )
    expect(trigger()).not.toHaveAttribute('tabindex', '-1')

    await userEvent.click(trigger())
    expect(onOpenChange).toHaveBeenCalledWith(true)
    // Still closed: the caller has not said otherwise
    expect(trigger()).not.toHaveAttribute('tabindex', '-1')

    rerender(<Currency open onOpenChange={onOpenChange} />)
    await screen.findByRole('listbox')
    expect(trigger()).toHaveAttribute('tabindex', '-1')
  })
})
