import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { Button } from './Button'

describe('Button', () => {
  it('draws a disabled outline button as plainly disabled, not as a live one', () => {
    render(
      <Button variant="outline" disabled>
        Add address
      </Button>
    )
    // Half opacity alone leaves a bordered button looking pressable
    expect(screen.getByRole('button', { name: 'Add address' })).toHaveClass(
      'disabled:border-border',
      'disabled:text-fg-disabled'
    )
  })

  it('ignores clicks while loading but stays focusable and named', async () => {
    const onClick = vi.fn()
    render(
      <Button loading onClick={onClick}>
        Send money
      </Button>
    )
    const button = screen.getByRole('button', { name: 'Send money' })
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toBeDisabled()

    await userEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('does not submit a form while loading', async () => {
    const onSubmit = vi.fn((event: SubmitEvent) => event.preventDefault())
    render(
      <form onSubmit={(event) => onSubmit(event.nativeEvent as SubmitEvent)}>
        <Button type="submit" loading>
          Send
        </Button>
      </form>
    )
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('clicks normally when not loading', async () => {
    const onClick = vi.fn()
    render(<Button onClick={onClick}>Send money</Button>)
    await userEvent.click(screen.getByRole('button', { name: 'Send money' }))
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('passes onClick and loading on to a child rendered with asChild', async () => {
    const onClick = vi.fn()
    const link = () => screen.getByRole('link', { name: 'See pricing' })
    const { rerender } = render(
      <Button asChild onClick={onClick}>
        <a href="#pricing">See pricing</a>
      </Button>
    )
    await userEvent.click(link())
    expect(onClick).toHaveBeenCalledOnce()
    expect(link()).not.toHaveAttribute('aria-busy')

    rerender(
      <Button asChild loading onClick={onClick}>
        <a href="#pricing">See pricing</a>
      </Button>
    )
    expect(link()).toHaveAttribute('aria-busy', 'true')
    expect(link()).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(link())
    expect(onClick).toHaveBeenCalledOnce()
    // fireEvent returns false when the default action was prevented
    expect(fireEvent.click(link())).toBe(false)
  })
})
