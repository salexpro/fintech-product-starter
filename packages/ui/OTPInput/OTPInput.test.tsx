import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { Field } from '../Field'
import { OTPInput, sanitizeOtp, type OTPInputProps } from './OTPInput'

function Code(props: Partial<OTPInputProps>) {
  const [value, setValue] = useState(props.value ?? '')
  return (
    <Field label="Authenticator code">
      <OTPInput {...props} value={value} onValueChange={setValue} />
    </Field>
  )
}

const input = () => screen.getByLabelText('Authenticator code')
const slots = () =>
  [...document.querySelectorAll('[data-slot]')].map(
    (slot) => slot.textContent ?? ''
  )

describe('sanitizeOtp', () => {
  it('keeps digits and cuts to the length', () => {
    expect(sanitizeOtp('12 34-56', 6)).toBe('123456')
    expect(sanitizeOtp('1234567890', 6)).toBe('123456')
    expect(sanitizeOtp('abc', 6)).toBe('')
  })
})

describe('OTPInput', () => {
  it('is one labelled text field that a phone can fill with the code', () => {
    render(<Code />)
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    expect(input()).toHaveAttribute('autocomplete', 'one-time-code')
    expect(input()).toHaveAttribute('inputmode', 'numeric')
    expect(input()).toHaveAttribute('maxlength', '6')
  })

  it('shows each digit in its own box as it is typed', async () => {
    render(<Code />)
    await userEvent.type(input(), '418')
    expect(input()).toHaveValue('418')
    expect(slots()).toEqual(['4', '1', '8', '', '', ''])
  })

  it('ignores anything that is not a digit', async () => {
    render(<Code />)
    await userEvent.type(input(), '4a1-8 x')
    expect(input()).toHaveValue('418')
  })

  it('takes a pasted code, spaces and all', async () => {
    render(<Code />)
    await userEvent.click(input())
    await userEvent.paste('418 207')
    expect(input()).toHaveValue('418207')
    expect(slots()).toEqual(['4', '1', '8', '2', '0', '7'])
  })

  it('stops at the length', async () => {
    render(<Code />)
    await userEvent.type(input(), '41820799')
    expect(input()).toHaveValue('418207')
  })

  it('removes the last digit on backspace', async () => {
    render(<Code value="418" />)
    await userEvent.type(input(), '{Backspace}')
    expect(input()).toHaveValue('41')
  })

  it('calls onComplete once, with the full code', async () => {
    const onComplete = vi.fn()
    render(<Code onComplete={onComplete} />)
    await userEvent.type(input(), '41820')
    expect(onComplete).not.toHaveBeenCalled()
    await userEvent.type(input(), '7')
    expect(onComplete).toHaveBeenCalledExactlyOnceWith('418207')
  })

  it('marks the box the next digit goes into while it has focus', async () => {
    render(<Code value="41" />)
    expect(document.querySelector('[data-active]')).toBeNull()
    await userEvent.click(input())
    const boxes = [...document.querySelectorAll('[data-slot]')]
    expect(boxes.findIndex((box) => box.hasAttribute('data-active'))).toBe(2)
    await userEvent.tab()
    expect(document.querySelector('[data-active]')).toBeNull()
  })

  it('supports another length', async () => {
    render(<Code length={4} />)
    await userEvent.type(input(), '123456')
    expect(input()).toHaveValue('1234')
    expect(slots()).toHaveLength(4)
  })

  it('takes its error and disabled state from the Field', () => {
    render(
      <Field label="Authenticator code" error="That code is not right" disabled>
        <OTPInput value="" onValueChange={() => {}} />
      </Field>
    )
    expect(input()).toHaveAttribute('aria-invalid', 'true')
    expect(input()).toHaveAccessibleDescription('That code is not right')
    expect(input()).toBeDisabled()
  })

  it('hides the boxes from screen readers', () => {
    render(<Code value="418" />)
    const picture = document.querySelector('[data-slot]')?.parentElement
    expect(picture).toHaveAttribute('aria-hidden', 'true')
  })
})

describe('the boxes on a narrow screen', () => {
  // happy-dom does no layout, so this holds the classes the layout rests
  // on. The width itself is checked in a browser at 320 px, where six
  // boxes at their full size are wider than the step-up dialog's field.
  it('let the boxes shrink to the width there is, never past it', () => {
    render(<Code />)
    const boxes = [...document.querySelectorAll<HTMLElement>('[data-slot]')]
    expect(boxes).toHaveLength(6)
    for (const box of boxes) {
      expect(box.className).not.toContain('shrink-0')
      expect(box.className).toContain('min-w-0')
    }
    const row = boxes[0].parentElement!
    expect(row.className).toContain('min-w-0')
    const wrapper = row.parentElement!
    expect(wrapper.className).toContain('max-w-full')
  })
})

describe('OTPInput, as focus leaves it', () => {
  it('hides the caret and keeps it in place, so a dialog keeps the focus moving on', async () => {
    const user = userEvent.setup()
    render(
      <>
        <Code />
        <button type="button">Next</button>
      </>
    )
    await user.click(input())
    const caret = document.querySelector('[data-caret]')
    expect(caret).not.toBeNull()
    expect(caret).not.toHaveClass('invisible')

    // Removed, it made a dialog's focus trap take the focus to the
    // dialog itself instead of the next button
    const removed = vi.fn()
    const observer = new MutationObserver((records) => {
      if (records.some((record) => record.removedNodes.length > 0)) removed()
    })
    observer.observe(document.body, { childList: true, subtree: true })
    await user.tab()
    await Promise.resolve()
    observer.disconnect()

    expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus()
    expect(document.querySelector('[data-caret]')).toBe(caret)
    expect(caret).toHaveClass('invisible')
    expect(removed).not.toHaveBeenCalled()
  })
})
