import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'

import { ApplyingFor } from './ApplyingFor'

it('asks who the account is for, and goes on here only for a person', async () => {
  render(
    <ApplyingFor>
      <p>the identity form</p>
    </ApplyingFor>
  )
  expect(screen.queryByText('the identity form')).toBeNull()
  expect(screen.getByRole('link', { name: 'For a business' })).toHaveAttribute(
    'href',
    '/app/business'
  )
  await userEvent.click(screen.getByRole('button', { name: 'For myself' }))
  expect(screen.getByText('the identity form')).toBeVisible()
  expect(screen.queryByText('Who is this account for?')).toBeNull()
})
