import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { CUSTOMER_ERROR_CODES } from '~domain/customers/customer'
import {
  INELIGIBLE_REASONS,
  type Capability,
  type IneligibleReason,
} from '~domain/eligibility/capabilities'

import { GateNotice } from './GateNotice'

const closed = (reason: IneligibleReason): Capability => ({
  allowed: false,
  reason,
})

describe('GateNotice', () => {
  it('is not there for somebody who may', () => {
    const { container } = render(<GateNotice capability={{ allowed: true }} />)
    expect(container).toBeEmptyDOMElement()
  })

  it.each([
    ['IDENTITY_NOT_VERIFIED', 'Verify your identity', '/app/onboarding'],
    ['SECOND_FACTOR_REQUIRED', 'Set it up', '/app/settings/security'],
    ['IDENTITY_DECLINED', 'Contact support', 'mailto:support@example.org'],
    ['ACCOUNT_RESTRICTED', 'Contact support', 'mailto:support@example.org'],
  ] as const)('for %s it leads to where that changes', (reason, name, href) => {
    render(<GateNotice capability={closed(reason)} />)
    expect(screen.getByRole('link', { name })).toHaveAttribute('href', href)
  })

  it('leads a business to its own verification', () => {
    render(
      <GateNotice
        capability={closed('IDENTITY_NOT_VERIFIED')}
        kind="business"
      />
    )
    expect(
      screen.getByRole('link', { name: 'Verify your business' })
    ).toHaveAttribute('href', '/app/business')
  })

  it('says that an account is closed, with nowhere to go', () => {
    render(<GateNotice capability={closed('ACCOUNT_CLOSED')} />)
    expect(screen.getByText('This account is closed')).toBeVisible()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('has its link under the words in a narrow column', () => {
    render(<GateNotice capability={closed('IDENTITY_NOT_VERIFIED')} narrow />)
    const words = screen.getByText(/a few questions and a short check/)
    expect(words).toContainElement(
      screen.getByRole('link', { name: 'Verify your identity' })
    )
  })

  it('has words for every reason there is, but the one the page itself says', () => {
    const silent = INELIGIBLE_REASONS.filter((reason) => {
      const { container, unmount } = render(
        <GateNotice capability={closed(reason)} />
      )
      const isEmpty = container.textContent === ''
      unmount()
      return isEmpty
    })
    expect(silent).toEqual([CUSTOMER_ERROR_CODES.required])
  })
})
