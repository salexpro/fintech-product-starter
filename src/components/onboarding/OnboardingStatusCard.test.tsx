import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import type { ApplicationState } from '~domain/onboarding/application'
import {
  ONBOARDING_STATUS_COPY,
  ONBOARDING_STATUSES,
  type OnboardingStatus,
} from '~domain/onboarding/status'

import type { OnboardingData } from './onboarding-query'
import { OnboardingStatusCard } from './OnboardingStatusCard'

/** The application each status is shown for, in its usual state. */
const STATE_OF: Record<OnboardingStatus, ApplicationState | null> = {
  not_started: null,
  in_progress: 'draft',
  being_checked: 'checking',
  more_needed: 'needs_info',
  with_reviewer: 'in_review',
  approved: 'approved',
  declined_can_retry: 'rejected',
  declined_final: 'rejected',
  expired: 'expired',
}

function viewOf(
  status: OnboardingStatus,
  patch: Partial<NonNullable<OnboardingData['application']>> = {}
): OnboardingData {
  const state = STATE_OF[status]
  return {
    status,
    timeline: [],
    application: state && {
      id: '0193a1f2-5b7c-7d3e-9f10-2a3b4c5d6e7f',
      state,
      answers: {
        residenceCountry: 'PT',
        employmentStatus: 'employed',
        sourceOfFunds: 'salary',
        politicallyExposed: false,
        expectedActivity: null,
      },
      requestedInfo: null,
      checkUrl: null,
      declineReason: null,
      submittedAt: null,
      decidedAt: null,
      createdAt: '2026-03-02T09:00:00.000Z',
      updatedAt: '2026-03-02T09:00:00.000Z',
      ...patch,
    },
  }
}

const card = () =>
  screen
    .getByRole('heading', { level: 2 })
    .closest('[data-status]') as HTMLElement

describe('OnboardingStatusCard', () => {
  it.each(ONBOARDING_STATUSES)(
    'shows the title, the words and the badge of %s',
    (status) => {
      render(<OnboardingStatusCard view={viewOf(status)} />)
      const copy = ONBOARDING_STATUS_COPY[status]
      expect(
        screen.getByRole('heading', { level: 2, name: copy.title })
      ).toBeInTheDocument()
      expect(screen.getByText(copy.body)).toBeInTheDocument()
      expect(within(card()).getByText(copy.label)).toBeInTheDocument()
      expect(card()).toHaveAttribute('data-status', status)
    }
  )

  it('gives a person declined for good a way to ask, by mail', () => {
    render(<OnboardingStatusCard view={viewOf('declined_final')} />)
    expect(
      screen.getByRole('link', { name: 'Contact support' })
    ).toHaveAttribute('href', 'mailto:support@example.org')
  })

  it('sends the person to the check while it waits for them, and says nothing of waiting', () => {
    render(
      <OnboardingStatusCard
        view={viewOf('in_progress', {
          state: 'hosted_check',
          checkUrl: '/app/onboarding/check/mock_kyc_1',
        })}
      />
    )
    expect(
      screen.getByRole('link', { name: /Finish the identity check/ })
    ).toHaveAttribute('href', '/app/onboarding/check/mock_kyc_1')
    expect(screen.queryByText('Waiting for the next step')).toBeNull()
  })

  it.each(['being_checked', 'with_reviewer'] as const)(
    'says the page is waiting while it is %s, and offers nothing to press',
    (status) => {
      render(<OnboardingStatusCard view={viewOf(status)} />)
      expect(screen.getByText('Waiting for the next step')).toBeInTheDocument()
      expect(screen.queryByRole('button')).toBeNull()
      expect(screen.queryByRole('link')).toBeNull()
    }
  )

  it('says why it was declined, when that is something the person may hear', () => {
    render(
      <OnboardingStatusCard
        view={viewOf('declined_can_retry', {
          declineReason: 'DOCUMENT_UNREADABLE',
        })}
      />
    )
    expect(
      screen.getByText('The document in your check could not be read.')
    ).toBeInTheDocument()
    expect(screen.queryByText(/DOCUMENT_UNREADABLE/)).toBeNull()
  })

  it('offers to start again after a decline that allows it', async () => {
    const onStartAgain = vi.fn()
    const { rerender } = render(
      <OnboardingStatusCard
        view={viewOf('declined_can_retry')}
        onStartAgain={onStartAgain}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: 'Start again' }))
    expect(onStartAgain).toHaveBeenCalledOnce()

    // Once the form is open, the button has done its job
    rerender(
      <OnboardingStatusCard
        view={viewOf('declined_can_retry')}
        onStartAgain={onStartAgain}
        formShown
      />
    )
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull()
  })

  it('offers only the way to ask after a decline for good', () => {
    render(
      <OnboardingStatusCard
        view={viewOf('declined_final')}
        onStartAgain={() => {}}
      />
    )
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getAllByRole('link')).toHaveLength(1)
  })

  it("points to the form when the next answer is the person's", () => {
    render(<OnboardingStatusCard view={viewOf('more_needed')} formShown />)
    expect(screen.getByRole('link', { name: 'Answer now' })).toHaveAttribute(
      'href',
      '#answers'
    )
  })

  it('leads back to the overview once verified', () => {
    render(<OnboardingStatusCard view={viewOf('approved')} />)
    expect(
      screen.getByRole('link', { name: /Go to your home page/ })
    ).toHaveAttribute('href', '/app')
  })
})
