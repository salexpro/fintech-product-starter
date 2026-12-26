import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import {
  ONBOARDING_STATUS_COPY,
  ONBOARDING_STATUSES,
} from '~domain/onboarding/status'

import { SetupCard } from './SetupCard'

describe('SetupCard', () => {
  it.each(ONBOARDING_STATUSES.filter((status) => status !== 'declined_final'))(
    'asks the person to finish setting up while they can (%s)',
    (status) => {
      render(<SetupCard status={status} />)
      expect(
        screen.getByRole('heading', { level: 2, name: 'Finish setting up' })
      ).toBeInTheDocument()
      expect(
        screen.getByText(new RegExp(ONBOARDING_STATUS_COPY[status].title))
      ).toBeInTheDocument()
      expect(screen.getByRole('link')).toHaveAttribute(
        'href',
        '/app/onboarding'
      )
    }
  )

  it('does not ask to finish after a decline that is final', () => {
    render(<SetupCard status="declined_final" />)
    expect(screen.queryByText(/Finish setting up/)).toBeNull()
    expect(screen.queryByText(/Until your identity is verified/)).toBeNull()
    expect(
      screen.getByRole('heading', {
        level: 2,
        name: ONBOARDING_STATUS_COPY.declined_final.title,
      })
    ).toBeInTheDocument()
    expect(screen.getByText(/we cannot take a new one/)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /See where it stands/ })
    ).toHaveAttribute('href', '/app/onboarding')
  })

  it('speaks of the business to a business, and leads to its page', () => {
    for (const status of ONBOARDING_STATUSES) {
      const { unmount } = render(<SetupCard status={status} kind="business" />)
      expect(document.body).not.toHaveTextContent(/identity/)
      expect(screen.getByRole('link')).toHaveAttribute('href', '/app/business')
      unmount()
    }
  })
})
