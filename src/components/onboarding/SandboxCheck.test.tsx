import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'

import { onboardingQueryKey, type OnboardingData } from './onboarding-query'
import { knowTab } from '~lib/after-write'
import { SandboxCheck, type SandboxCheckProps } from './SandboxCheck'

const push = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  push.mockReset()
})

const REFERENCE = 'mock_kyc_1'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

/** What the onboarding page held before the person left for the check. */
const before: OnboardingData = {
  status: 'in_progress',
  application: {
    id: '0193a1f2-5b7c-7d3e-9f10-2a3b4c5d6e7f',
    state: 'hosted_check',
    answers: {
      residenceCountry: 'PT',
      employmentStatus: 'employed',
      sourceOfFunds: 'salary',
      politicallyExposed: false,
      expectedActivity: null,
    },
    requestedInfo: null,
    checkUrl: `/app/onboarding/check/${REFERENCE}`,
    declineReason: null,
    submittedAt: '2026-03-02T09:00:00.000Z',
    decidedAt: null,
    createdAt: '2026-03-02T09:00:00.000Z',
    updatedAt: '2026-03-02T09:00:00.000Z',
  },
  timeline: [],
}

/** What the screen's live region says. */
const announced = () =>
  document.querySelector('[data-slot="live-region"]')?.textContent ?? ''

function renderCheck(props: Partial<SandboxCheckProps> = {}) {
  const client = new QueryClient()
  client.setQueryData(onboardingQueryKey, before)
  render(
    <QueryClientProvider client={client}>
      <LiveRegion>
        <SandboxCheck
          reference={REFERENCE}
          phase="open"
          outcome={null}
          resultAt={null}
          resultReady={false}
          {...props}
        />
      </LiveRegion>
    </QueryClientProvider>
  )
  return { client }
}

describe('SandboxCheck', () => {
  it('drops what the onboarding page held before it goes back there', async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        reference: REFERENCE,
        phase: 'picked',
        outcome: 'approve',
        resultAt: '2026-03-02T09:00:20.000Z',
        expiresAt: '2026-03-02T09:30:00.000Z',
      })
    )
    const { client } = renderCheck()
    let heldOnTheWay: unknown = 'not asked'
    // The page it goes to may have been read before the check
    const dropPages = vi.fn()
    const done = knowTab({ dropPages, markOld: vi.fn(), askAgain: vi.fn() })
    push.mockImplementation(() => {
      heldOnTheWay = client.getQueryData(onboardingQueryKey)
      expect(dropPages).toHaveBeenCalledOnce()
    })

    await userEvent.click(screen.getByRole('radio', { name: /Approve/ }))
    await userEvent.click(
      screen.getByRole('button', { name: 'Finish the check' })
    )

    await vi.waitFor(() => expect(push).toHaveBeenCalledWith('/app/onboarding'))
    done()
    // The page then starts from the server's answer, not from a copy
    // that still offers to finish the check
    expect(heldOnTheWay).toBeUndefined()
  })

  it('sends one pick for two presses in one frame', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        json({
          reference: REFERENCE,
          phase: 'picked',
          outcome: 'refer',
          resultAt: '2026-03-02T09:00:20.000Z',
          expiresAt: '2026-03-02T09:30:00.000Z',
        })
      )
    )
    renderCheck()
    await userEvent.click(
      screen.getByRole('radio', { name: /Send to a reviewer/ })
    )
    const button = screen.getByRole('button', { name: 'Finish the check' })
    act(() => {
      button.click()
      button.click()
    })
    await vi.waitFor(() => expect(push).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('keeps its button, and asks for a pick when there is none', async () => {
    renderCheck()
    const finish = screen.getByRole('button', { name: 'Finish the check' })
    expect(finish).toBeEnabled()

    await userEvent.click(finish)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Pick how the check ends'
    )
    const group = screen.getByRole('radiogroup')
    expect(group).toHaveAttribute('aria-invalid', 'true')
    expect(
      document.getElementById(group.getAttribute('aria-describedby')!)
    ).toHaveTextContent('Pick how the check ends')
    expect(fetchMock).not.toHaveBeenCalled()
    // Focus moves to the choices, where the answer is missing
    await vi.waitFor(() =>
      expect(screen.getByRole('radio', { name: /Approve/ })).toHaveFocus()
    )

    // Picking clears it
    await userEvent.click(screen.getByRole('radio', { name: /Approve/ }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  describe('once picked', () => {
    const resultAt = new Date(Date.now() + 20_000).toISOString()

    it('says the result is on its way, and says so no more once it is ready', () => {
      vi.useFakeTimers()
      try {
        renderCheck({ phase: 'picked', outcome: 'approve', resultAt })
        expect(screen.getByText(/You picked: Approve/)).toBeInTheDocument()
        expect(screen.getByText(/in a few seconds/)).toBeInTheDocument()

        expect(announced()).toBe('')

        act(() => vi.advanceTimersByTime(21_000))
        expect(screen.queryByText(/in a few seconds/)).toBeNull()
        expect(
          screen.getByText(/The result is ready/, { selector: 'p' })
        ).toBeInTheDocument()
        // Read out once, through the screen's one region
        expect(announced()).toMatch(/The result is ready/)
        expect(document.querySelectorAll('[aria-live]')).toHaveLength(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('says the result is ready when it was by the time the page was drawn', () => {
      renderCheck({
        phase: 'picked',
        outcome: 'refer',
        resultAt: '2026-03-02T09:00:20.000Z',
        resultReady: true,
      })
      expect(screen.getByText(/The result is ready/)).toBeInTheDocument()
      expect(screen.queryByText(/in a few seconds/)).toBeNull()
    })

    it('never calls a check left to run out finished', () => {
      vi.useFakeTimers()
      try {
        renderCheck({ phase: 'picked', outcome: 'expire', resultAt })
        expect(screen.queryByText(/is finished/)).toBeNull()
        expect(screen.getByText(/closes in a few seconds/)).toBeInTheDocument()

        act(() => vi.advanceTimersByTime(21_000))
        expect(
          screen.getByText(/closed because it was not finished in time/, {
            selector: 'p',
          })
        ).toBeInTheDocument()
        expect(announced()).toMatch(/has closed/)
      } finally {
        vi.useRealTimers()
      }
    })
  })
})
