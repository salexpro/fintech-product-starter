import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { Switch } from './Switch'

describe('Switch', () => {
  it("is described by its description only when shown, after the caller's own", () => {
    render(
      <>
        <p id="codes">Codes change every 30 seconds.</p>
        <Switch
          label="Two-step verification"
          description="Ask for a code at sign-in."
          aria-describedby="codes"
        />
        <Switch aria-label="Round up purchases" description="Not shown." />
      </>
    )
    expect(
      screen.getByRole('switch', { name: 'Two-step verification' })
    ).toHaveAccessibleDescription(
      'Codes change every 30 seconds. Ask for a code at sign-in.'
    )
    expect(
      screen.getByRole('switch', { name: 'Round up purchases' })
    ).not.toHaveAttribute('aria-describedby')
  })
})
