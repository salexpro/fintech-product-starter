import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { Checkbox } from './Checkbox'

describe('Checkbox', () => {
  it("is described by its description only when shown, after the caller's own", () => {
    render(
      <>
        <p id="terms">Terms apply.</p>
        <Checkbox
          label="I accept the terms"
          description="Transfers cannot be reversed."
          aria-describedby="terms"
        />
        <Checkbox aria-label="Select transfer" description="Not shown." />
      </>
    )
    expect(
      screen.getByRole('checkbox', { name: 'I accept the terms' })
    ).toHaveAccessibleDescription('Terms apply. Transfers cannot be reversed.')
    expect(
      screen.getByRole('checkbox', { name: 'Select transfer' })
    ).not.toHaveAttribute('aria-describedby')
  })
})
