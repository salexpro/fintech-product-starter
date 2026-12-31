import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { DemoCapsProvider } from '~components/demo/demo-caps'
import { ApiError } from '~lib/api/errors'

import { ErrorWords } from './ErrorWords'

vi.mock('next/navigation', () => ({ usePathname: () => '/app/withdraw' }))

const signedOut = new ApiError(401, {
  type: 'about:blank',
  title: 'Unauthorized',
  status: 401,
  code: 'UNAUTHENTICATED',
  detail: 'Sign in to continue.',
})

describe('ErrorWords', () => {
  it('leads somebody whose session has ended to sign in, and back to this page', () => {
    render(<ErrorWords error={signedOut} />)
    expect(
      screen.getByRole('link', { name: 'Sign in to continue.' })
    ).toHaveAttribute('href', '/sign-in?next=%2Fapp%2Fwithdraw')
  })

  it('leads to the demo page in the demo, where nobody has a password', () => {
    render(
      <DemoCapsProvider on>
        <ErrorWords error={signedOut} />
      </DemoCapsProvider>
    )
    expect(screen.getByRole('link')).toHaveAttribute(
      'href',
      '/demo?next=%2Fapp%2Fwithdraw'
    )
  })

  it('says anything else in words alone', () => {
    const { container } = render(<ErrorWords error={new Error('boom')} />)
    expect(container).toHaveTextContent('That did not go through. Try again.')
    expect(screen.queryByRole('link')).toBeNull()
  })
})
