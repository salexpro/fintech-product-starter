import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { OnboardingStatus } from '~domain/onboarding/status'

import type { OnboardingData } from './onboarding-query'
import { OnboardingFlow } from './OnboardingFlow'

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

function viewOf(
  status: OnboardingStatus,
  state: NonNullable<OnboardingData['application']>['state']
): OnboardingData {
  return {
    status,
    timeline: [],
    application: {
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
    },
  }
}

function renderFlow(initial: OnboardingData) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <OnboardingFlow name="Sam Patel" initial={initial} />
    </QueryClientProvider>
  )
}

describe('OnboardingFlow', () => {
  it('moves focus to where the person stands after a sending', async () => {
    fetchMock.mockResolvedValueOnce(json(viewOf('being_checked', 'submitted')))
    renderFlow(viewOf('in_progress', 'draft'))
    await userEvent.click(
      screen.getByRole('button', { name: 'Send for checking' })
    )
    const heading = await screen.findByRole('heading', {
      name: 'We are checking your details',
    })
    // The form and its button are gone, so focus would fall to the page
    expect(
      screen.queryByRole('button', { name: 'Send for checking' })
    ).toBeNull()
    await vi.waitFor(() => expect(heading).toHaveFocus())
  })

  it('moves focus to where the person stands after a save', async () => {
    fetchMock.mockResolvedValueOnce(json(viewOf('in_progress', 'draft')))
    renderFlow(viewOf('in_progress', 'draft'))
    await userEvent.click(
      screen.getByRole('button', { name: 'Save for later' })
    )
    await vi.waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Finish your application' })
      ).toHaveFocus()
    )
  })

  it('moves focus to the first question after "Start again"', async () => {
    renderFlow(viewOf('declined_can_retry', 'rejected'))
    await userEvent.click(screen.getByRole('button', { name: 'Start again' }))
    await vi.waitFor(() =>
      expect(
        screen.getByRole('combobox', { name: /Country you live in/ })
      ).toHaveFocus()
    )
  })
})
