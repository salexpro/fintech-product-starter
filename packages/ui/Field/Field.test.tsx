import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { Input } from '../Input'
import { Field } from './Field'

describe('Field', () => {
  it('labels the control and describes it with the hint and error', () => {
    render(
      <Field label="Routing number" hint="Nine digits." error="Too short">
        <Input />
      </Field>
    )
    const input = screen.getByLabelText('Routing number')
    expect(input).toHaveAccessibleDescription('Nine digits. Too short')
    expect(input).toHaveAttribute('aria-invalid', 'true')
  })

  it('passes required and disabled to the control', () => {
    render(
      <Field label="Name" required disabled>
        <Input />
      </Field>
    )
    const input = screen.getByLabelText(/Name/)
    expect(input).toBeRequired()
    expect(input).toBeDisabled()
  })

  it('lets props on the control win', () => {
    render(
      <Field label="Name" controlId="from-field">
        <Input id="own-id" />
      </Field>
    )
    expect(screen.getByRole('textbox')).toHaveAttribute('id', 'own-id')
  })

  it('leaves a control outside a Field alone', () => {
    render(<Input aria-label="Search" />)
    const input = screen.getByRole('textbox', { name: 'Search' })
    expect(input).not.toHaveAttribute('aria-invalid')
    expect(input).not.toHaveAttribute('aria-describedby')
  })
})
