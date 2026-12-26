import { QueryClient } from '@tanstack/react-query'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { json, problem, renderWith } from '~components/transfers/test-helpers'

import { priceHistoryQueryOptions, quoteQueryOptions } from './queries'
import { ShareCard } from './ShareCard'
import { quote } from './test-orders'

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

const day = (...prices: string[]) => ({
  symbol: 'ACME' as const,
  range: '1D' as const,
  points: prices.map((price, hour) => ({
    at: `2026-03-01T0${hour}:00:00.000Z`,
    price,
  })),
})

const newClient = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })

/** The card as the page has it from the first paint on. */
function renderCard(price: string, ...past: string[]) {
  const client = newClient()
  client.setQueryData(quoteQueryOptions('ACME').queryKey, quote({ price }))
  client.setQueryData(
    priceHistoryQueryOptions('ACME', '1D').queryKey,
    day(...past)
  )
  return renderWith(<ShareCard symbol="ACME" isSimulated />, client)
}

const change = () => screen.getByText('past day').parentElement!

describe('ShareCard', () => {
  it('says the price in cents and how far it moved, and claims no more of the range', () => {
    renderCard('128.4567', '127.1500', '129.9000', '126.8000', '128.0000')
    expect(screen.getByTestId('quote-price')).toHaveTextContent(/^\$128\.46$/)
    // From the first point of the chart, which its baseline shows
    expect(change()).toHaveTextContent('+$1.31 (+1.03%) past day')
    // The chart draws a few of the prices, so it does not know the extremes
    expect(screen.queryByText(/lowest|highest/i)).toBeNull()
    expect(
      screen.getByText('This market is simulated and never closes.')
    ).toBeVisible()
  })

  it.each([
    ['up', '101.0000', '+$1.00 (+1.00%)', 'text-positive'],
    ['down', '99.0000', '−$1.00 (−1.00%)', 'text-negative'],
    ['level', '100.0000', '$0.00 (0.00%)', 'text-fg-muted'],
  ])(
    'says that it went %s with a sign, and not by its colour alone',
    (_, price, words, ink) => {
      renderCard(price, '100.0000', '100.5000')
      expect(change()).toHaveTextContent(words)
      expect(within(change()).getByText(/%/)).toHaveClass(ink)
    }
  )

  it('keeps the line under its own name while another range loads', async () => {
    let answer!: (response: Response) => void
    fetchMock.mockImplementation(
      () => new Promise((resolve) => (answer = resolve))
    )
    renderCard('128.0000', '127.0000', '128.0000')
    await userEvent.click(screen.getByRole('radio', { name: '1W, 1 week' }))
    expect(
      screen.getByRole('slider', { name: 'Price of Acme Robotics, past day' })
    ).toHaveAttribute('aria-busy', 'true')

    answer(json({ ...day('120.0000', '125.0000'), range: '1W' }))
    expect(
      await screen.findByRole('slider', {
        name: 'Price of Acme Robotics, past week',
      })
    ).toBeVisible()
    expect(screen.getByText('past week').parentElement).toHaveTextContent(
      '+$8.00 (+6.67%) past week'
    )
  })

  it('says so when there is no price, and shows none', async () => {
    fetchMock.mockImplementation(async () => problem(503, 'PRICE_UNAVAILABLE'))
    const { container } = renderWith(<ShareCard symbol="ACME" />, newClient())
    expect(await screen.findByText('No price right now')).toBeVisible()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The chart did not load'
    )
    expect(container.textContent).not.toContain('$')
  })
})
