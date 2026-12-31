import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ComponentProps } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SegmentedControl } from './SegmentedControl'

const options = [
  { value: 'week', label: '1W', name: '1 week' },
  { value: 'month', label: '1M', name: '1 month' },
  { value: 'all', label: 'All' },
] as const
type Value = (typeof options)[number]['value']

function Range({
  onPick,
  ...props
}: { onPick?: (value: Value) => void } & Partial<
  ComponentProps<typeof SegmentedControl<Value>>
>) {
  const [value, setValue] = useState<Value>('month')
  return (
    <SegmentedControl
      aria-label="How far back"
      value={value}
      onValueChange={(next) => {
        onPick?.(next)
        setValue(next)
      }}
      options={options}
      {...props}
    />
  )
}

const radio = (name: string) => screen.getByRole('radio', { name })

describe('SegmentedControl', () => {
  it('is a named group of choices, one of them picked', () => {
    render(<Range />)
    expect(
      screen.getByRole('radiogroup', { name: 'How far back' })
    ).toBeInTheDocument()
    expect(
      screen
        .getAllByRole('radio')
        .map((one) => one.getAttribute('aria-checked'))
    ).toEqual(['false', 'true', 'false'])
  })

  it('says a short label as it is written and in full, and a label that is a word once', () => {
    render(<Range />)
    expect(radio('1W, 1 week')).toHaveTextContent(/^1W$/)
    expect(radio('All')).not.toHaveAttribute('aria-label')
  })

  it('picks with a click', async () => {
    const onPick = vi.fn()
    render(<Range onPick={onPick} />)
    await userEvent.click(radio('1W, 1 week'))
    expect(onPick).toHaveBeenCalledExactlyOnceWith('week')
    expect(radio('1W, 1 week')).toBeChecked()
    expect(radio('1M, 1 month')).not.toBeChecked()
  })

  it('is one stop for the Tab key, and the arrows pick the next', async () => {
    const user = userEvent.setup()
    render(<Range />)
    await user.tab()
    expect(radio('1M, 1 month')).toHaveFocus()
    // The focus moves while the key is down, and takes the choice along
    await user.keyboard('{ArrowRight>}')
    await waitFor(() => expect(radio('All')).toBeChecked())
    expect(radio('All')).toHaveFocus()
    // Around the end
    await user.keyboard('{/ArrowRight}{ArrowRight>}')
    await waitFor(() => expect(radio('1W, 1 week')).toBeChecked())
    await user.keyboard('{/ArrowRight}')
    await user.tab()
    expect(screen.getByRole('radiogroup')).not.toContainElement(
      document.activeElement as HTMLElement
    )
  })

  it('stays with the caller when the caller does not take the choice', () => {
    const onValueChange = vi.fn()
    render(<Range value="all" onValueChange={onValueChange} />)
    fireEvent.click(radio('1W, 1 week'))
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('week')
    expect(radio('All')).toBeChecked()
  })

  it('takes no choice while it is disabled', async () => {
    const onPick = vi.fn()
    render(<Range disabled onPick={onPick} />)
    await userEvent.click(radio('1W, 1 week'))
    expect(onPick).not.toHaveBeenCalled()
    expect(radio('1W, 1 week')).toBeDisabled()
  })

  describe('the raised part', () => {
    const indicator = () =>
      screen
        .getByRole('radiogroup')
        .querySelector<HTMLElement>('[data-slot="segmented-indicator"]')

    /** Choices of 40 pixels in a row, as a browser would lay them out. */
    const stubLayout = () => {
      const at = (element: HTMLElement) =>
        [...element.parentElement!.querySelectorAll('[role="radio"]')].indexOf(
          element
        )
      const stub = (
        name: 'offsetLeft' | 'offsetTop' | 'offsetWidth' | 'offsetHeight',
        read: (element: HTMLElement) => number
      ) =>
        vi
          .spyOn(HTMLElement.prototype, name, 'get')
          .mockImplementation(function (this: HTMLElement) {
            return read(this)
          })
      stub('offsetLeft', (element) => 4 + at(element) * 44)
      stub('offsetTop', () => 4)
      stub('offsetWidth', () => 40)
      stub('offsetHeight', () => 24)
    }

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('slides to the choice that is picked, as in Tabs', async () => {
      stubLayout()
      render(<Range />)
      expect(indicator()).toHaveStyle({ width: '40px', translate: '48px 4px' })
      const same = indicator()
      await userEvent.click(radio('All'))
      await waitFor(() =>
        expect(indicator()).toHaveStyle({ translate: '92px 4px' })
      )
      // One part that moves, not a new one in the other place
      expect(indicator()).toBe(same)
      expect(indicator()).toHaveAttribute('aria-hidden', 'true')
    })

    it('is drawn by the choice itself until the choices are measured', () => {
      // No layout: the same as the server's page before it is live
      render(<Range />)
      expect(indicator()).toBeNull()
      expect(radio('1M, 1 month').className).toMatch(/\bshadow-card\b/)
      expect(radio('All').className).not.toMatch(/\bshadow-card\b/)
    })
  })
})
