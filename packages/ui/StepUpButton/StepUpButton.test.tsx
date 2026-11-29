import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { StepUpButton } from './StepUpButton'

const button = () =>
  screen.getByRole('button', { name: 'Sign out other sessions' })

describe('StepUpButton', () => {
  it('keeps its name and says in its description that a code is needed', () => {
    render(<StepUpButton>Sign out other sessions</StepUpButton>)
    expect(button()).toHaveAccessibleDescription(
      'Asks for your authenticator code first'
    )
    expect(button()).toHaveAttribute('data-step-up', 'required')
  })

  it('says so once the person has verified', () => {
    render(<StepUpButton verified>Sign out other sessions</StepUpButton>)
    expect(button()).toHaveAccessibleDescription('You verified a moment ago')
    expect(button()).toHaveAttribute('data-step-up', 'verified')
  })

  it('takes a hint of its own, next to another description', () => {
    render(
      <>
        <StepUpButton hint="Asks for a code" aria-describedby="more">
          Sign out other sessions
        </StepUpButton>
        <p id="more">This cannot be undone.</p>
      </>
    )
    expect(button()).toHaveAccessibleDescription(
      'This cannot be undone. Asks for a code'
    )
  })

  it('shows the hint as a tooltip on focus', async () => {
    render(<StepUpButton>Sign out other sessions</StepUpButton>)
    await userEvent.tab()
    expect(button()).toHaveFocus()
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Asks for your authenticator code first'
    )
  })

  it('clicks like a button', async () => {
    const onClick = vi.fn()
    render(
      <StepUpButton onClick={onClick}>Sign out other sessions</StepUpButton>
    )
    await userEvent.click(button())
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('ignores clicks while the prompt is open, and while loading', async () => {
    const onClick = vi.fn()
    const { rerender } = render(
      <StepUpButton verifying onClick={onClick}>
        Sign out other sessions
      </StepUpButton>
    )
    expect(button()).toHaveAttribute('aria-busy', 'true')
    await userEvent.click(button())

    rerender(
      <StepUpButton loading onClick={onClick}>
        Sign out other sessions
      </StepUpButton>
    )
    await userEvent.click(button())
    expect(onClick).not.toHaveBeenCalled()
  })

  it('can be disabled', () => {
    render(<StepUpButton disabled>Sign out other sessions</StepUpButton>)
    expect(button()).toBeDisabled()
  })
})
