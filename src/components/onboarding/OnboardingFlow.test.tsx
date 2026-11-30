import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'
import type { OnboardingStatus } from '~domain/onboarding/status'

import { onboardingQueryKey, type OnboardingData } from './onboarding-query'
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
  const client = new QueryClient()
  // The app's providers mount the one live region of a screen
  render(
    <QueryClientProvider client={client}>
      <LiveRegion>
        <OnboardingFlow name="Sam Patel" initial={initial} />
      </LiveRegion>
    </QueryClientProvider>
  )
  return { client }
}

/** What the screen's live region says. */
const announced = () =>
  document.querySelector('[data-slot="live-region"]')?.textContent ?? ''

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

  it('reads out a status that arrives by polling, and not the first one', async () => {
    const { client } = renderFlow(viewOf('being_checked', 'checking'))
    // The page speaks through the screen's region and adds none of its own
    expect(document.querySelectorAll('[aria-live]')).toHaveLength(1)
    expect(announced()).toBe('')

    // As a poll would bring it
    act(() => {
      client.setQueryData(onboardingQueryKey, viewOf('approved', 'approved'))
    })
    await vi.waitFor(() =>
      expect(announced()).toBe('Your identity is verified')
    )
  })

  it('reads out what the person did, not the status it led to', async () => {
    fetchMock.mockResolvedValueOnce(json(viewOf('being_checked', 'submitted')))
    renderFlow(viewOf('in_progress', 'draft'))
    await userEvent.click(
      screen.getByRole('button', { name: 'Send for checking' })
    )
    await vi.waitFor(() => expect(announced()).toBe('Your answers were sent.'))
  })

  it('keeps what it knows when a poll fails, and says so in a small notice', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    render(
      <QueryClientProvider client={client}>
        <OnboardingFlow
          name="Sam Patel"
          initial={viewOf('being_checked', 'checking')}
        />
      </QueryClientProvider>
    )
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            type: 'about:blank',
            title: 'Service Unavailable',
            status: 503,
            code: 'SERVICE_UNAVAILABLE',
            detail: 'Try again later.',
          }),
          {
            status: 503,
            headers: { 'content-type': 'application/problem+json' },
          }
        )
      )
    )
    await act(() => client.refetchQueries({ queryKey: onboardingQueryKey }))

    expect(
      await screen.findByText(/could not check for news/)
    ).toBeInTheDocument()
    // The card still says where the person stood
    expect(
      screen.getByRole('heading', { name: 'We are checking your details' })
    ).toBeInTheDocument()
  })
})
