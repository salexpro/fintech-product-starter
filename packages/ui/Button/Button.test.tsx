import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { Button } from './Button'

describe('Button', () => {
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
})
