import { QueryClient } from '@tanstack/react-query'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { json, problem, renderWith } from '~components/transfers/test-helpers'

import {
  portfolioHistoryQueryOptions,
  portfolioQueryKey,
  type ApiPortfolio,
  type ApiPortfolioHistory,
} from './portfolio-queries'
import {
  acme,
  acusd,
  dollars,
  history,
  nothing,
  portfolio,
} from './test-portfolio'
import { TotalCard } from './TotalCard'

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

function renderCard(known: {
  portfolio?: ApiPortfolio
  history?: ApiPortfolioHistory
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  if (known.portfolio) client.setQueryData(portfolioQueryKey, known.portfolio)
  if (known.history) {
    client.setQueryData(
      portfolioHistoryQueryOptions('1M').queryKey,
      known.history
    )
  }
  return { client, ...renderWith(<TotalCard />, client) }
}

/** The answer of each route, by the end of its path. */
const answers = (byPath: Record<string, () => Response>) =>
  fetchMock.mockImplementation(async (request) => {
    const { pathname, search } = new URL((request as Request).url)
    const answer = byPath[pathname.replace('/api/v1/', '') + search]
    return answer ? answer() : never()
  })

const figure = (label: string) =>
  screen.getByText(label, { selector: 'dt' }).nextElementSibling

describe('TotalCard', () => {
  it('says the total, how it changed over the range, and what moved it', () => {
    renderCard({ portfolio: portfolio(), history: history() })
    expect(
      screen.getByRole('heading', { name: 'Total' }).parentElement
    ).toHaveTextContent('$1,666.30')
    expect(screen.getByText('past month')).toHaveTextContent(
      '+$166.30 past month'
    )
    // 200.00 less 40.00 and 6.30 more is that change from 1,500.00
    expect(figure('Money in')).toHaveTextContent('+$200.00')
    expect(figure('Money out')).toHaveTextContent('−$40.00')
    expect(figure('From prices')).toHaveTextContent('+$6.30')
    expect(
      screen.getByRole('slider', { name: 'Your total, past month' })
    ).toBeVisible()
  })

  it('has figures that add up to the change also when the line was read a moment later', () => {
    const later = history()
    later.points[2] = { at: '2026-03-01T10:00:09.000Z', total: '1673.80' }
    renderCard({ portfolio: portfolio(), history: later })
    // 200.00 less 40.00 and 6.30, and not the 13.80 up to the line's own end
    expect(screen.getByText('past month')).toHaveTextContent('+$166.30')
    expect(figure('From prices')).toHaveTextContent('+$6.30')
  })

  it('says since when for an account younger than the range', () => {
    renderCard({
      portfolio: portfolio(),
      history: history({ since: '2026-02-10T10:00:00.000Z' }),
    })
    expect(screen.getByText(/^Since/)).toHaveTextContent(/Feb 10/)
  })

  it('keeps the line on screen, under its own name, while another range loads', async () => {
    let answer!: (response: Response) => void
    fetchMock.mockImplementation(
      () => new Promise((resolve) => (answer = resolve))
    )
    renderCard({ portfolio: portfolio(), history: history() })
    await userEvent.click(screen.getByRole('radio', { name: '3M, 3 months' }))
    const asked = new URL((fetchMock.mock.calls[0][0] as Request).url)
    expect(asked.search).toBe('?range=3M')
    expect(
      screen.getByRole('slider', { name: 'Your total, past month' })
    ).toHaveAttribute('aria-busy', 'true')

    answer(json(history({ range: '3M', moneyIn: '900.00' })))
    expect(
      await screen.findByRole('slider', { name: 'Your total, past 3 months' })
    ).not.toHaveAttribute('aria-busy')
    expect(figure('Money in')).toHaveTextContent('+$900.00')
    // The change is that of the line
    expect(screen.getByText('past 3 months')).toBeVisible()
    expect(screen.queryByText('past month')).toBeNull()
  })

  it('never takes money that has just arrived for a gain', async () => {
    let answer!: (response: Response) => void
    fetchMock.mockImplementation(
      () => new Promise((resolve) => (answer = resolve))
    )
    const { client } = renderCard({
      portfolio: portfolio(),
      history: history(),
    })
    // A deposit of $500.00 settles while the card is on screen
    act(() => {
      client.setQueryData(
        portfolioQueryKey,
        portfolio({
          asOf: '2026-03-01T10:00:20.000Z',
          total: '2166.30',
          positions: [{ ...dollars, quantity: '1859.50' }, acusd, acme],
        })
      )
    })
    expect(await screen.findByText('past month')).toHaveTextContent('+$666.30')
    // The line is still the one from before, and speaks for itself
    expect(figure('From prices')).toHaveTextContent('+$6.30')
    expect(figure('Money in')).toHaveTextContent('+$200.00')
    // It is asked for again at once
    const asked = new URL((fetchMock.mock.calls[0][0] as Request).url)
    expect(asked.pathname).toBe('/api/v1/portfolio/history')
    await act(async () =>
      answer(
        json(
          history({
            points: [
              { at: '2026-01-29T10:00:00.000Z', total: '1500.00' },
              { at: '2026-03-01T10:00:21.000Z', total: '2166.30' },
            ],
            moneyIn: '700.00',
          })
        )
      )
    )
    await waitFor(() =>
      expect(figure('Money in')).toHaveTextContent('+$700.00')
    )
    expect(figure('From prices')).toHaveTextContent('+$6.30')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not ask for the past again when only the prices moved', async () => {
    const { client } = renderCard({
      portfolio: portfolio(),
      history: history(),
    })
    act(() => {
      client.setQueryData(
        portfolioQueryKey,
        portfolio({
          asOf: '2026-03-01T10:00:15.000Z',
          total: '1667.30',
          positions: [dollars, acusd, { ...acme, value: '257.80' }],
        })
      )
    })
    await waitFor(() =>
      expect(figure('From prices')).toHaveTextContent('+$7.30')
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('says only the figure and one sentence before the first money', () => {
    renderCard({
      portfolio: nothing,
      history: history({ points: [], moneyIn: '0.00', moneyOut: '0.00' }),
    })
    expect(screen.getByText('$0.00')).toBeInTheDocument()
    expect(screen.getByText(/show here once money has come in/)).toBeVisible()
    // Nothing to choose a range of, and nothing to compare with
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByRole('slider')).toBeNull()
    expect(screen.queryByText('past month')).toBeNull()
    expect(screen.queryByText('Money in')).toBeNull()
  })

  it('draws the line once the first money is there', async () => {
    fetchMock.mockImplementation(async () =>
      json(history({ since: '2026-03-01T10:00:00.000Z' }))
    )
    const { client } = renderCard({
      portfolio: nothing,
      history: history({ points: [], moneyIn: '0.00', moneyOut: '0.00' }),
    })
    expect(fetchMock).not.toHaveBeenCalled()
    act(() => {
      client.setQueryData(portfolioQueryKey, portfolio())
    })
    expect(await screen.findByRole('slider')).toBeVisible()
  })

  it('makes no total up while a share has no price', () => {
    renderCard({
      portfolio: portfolio({ total: null, dayAgo: null }),
      history: history(),
    })
    expect(screen.getByText('Not known right now')).toBeVisible()
    expect(screen.queryByText('past month')).toBeNull()
  })

  it('says so when nothing loaded, and tries the chart again on request', async () => {
    answers({
      portfolio: () => problem(503, 'SERVICE_UNAVAILABLE'),
      'portfolio/history?range=1M': () => problem(503, 'SERVICE_UNAVAILABLE'),
    })
    const { container } = renderCard({})
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The chart did not load')
    expect(await screen.findByText('Not known right now')).toBeVisible()
    // Nothing pulses on as if an answer could still come
    expect(container.querySelector('.motion-safe\\:animate-pulse')).toBeNull()

    answers({ 'portfolio/history?range=1M': () => json(history()) })
    await userEvent.click(
      within(alert).getByRole('button', { name: 'Try again' })
    )
    await waitFor(() => expect(screen.getByRole('slider')).toBeVisible())
  })
})
