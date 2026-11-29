import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { Field } from '../Field'
import { PasswordInput } from './PasswordInput'

describe('PasswordInput', () => {
  it('cannot show the value of a disabled Field', () => {
    render(
      <Field label="Password" disabled>
        <PasswordInput defaultValue="correct horse battery" />
      </Field>
    )
    expect(screen.getByLabelText('Password')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Show password' })).toBeDisabled()
  })

  it("keeps the caller's wrapperClassName next to its own padding", () => {
    render(<PasswordInput aria-label="Password" wrapperClassName="mt-2" />)
    expect(screen.getByLabelText('Password').parentElement).toHaveClass(
      'mt-2',
      'pr-1'
    )
  })
})
