import { QueryClient } from '@tanstack/react-query'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { acme, dollars, portfolio } from '~components/balances/test-portfolio'
import type { ApiPortfolio } from '~components/balances/portfolio-queries'
import { json, problem, renderWith } from '~components/transfers/test-helpers'

import { InstrumentList } from './InstrumentList'
import { LatestOrders } from './LatestOrders'
import { OpenOrders } from './OpenOrders'
import { ShareHolding } from './ShareHolding'
import { filled, instrument, order, quote } from './test-orders'
import type { ApiInstrument, ApiOrder } from './types'

// What stands around the chart of a share and in the list of shares

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)
beforeEach(() => {
  fetchMock.mockReset()
})

const refused = () => problem(503, 'SERVICE_UNAVAILABLE')

interface World {
  portfolio?: ApiPortfolio | null
  orders?: ApiOrder[] | null
  instruments?: ApiInstrument[] | null
  /** The prices of the last day of every share. */
  prices?: string[] | null
}

/** What the API answers. Null is a route that does not. */
function world({
  portfolio: held = portfolio(),
  orders,
  instruments,
  prices,
}: World) {
  fetchMock.mockImplementation(async (request) => {
    const { pathname } = new URL((request as Request).url)
    const answer = (value: unknown) =>
      value === null ? refused() : json(value)
    if (pathname.endsWith('/portfolio')) return answer(held)
    if (pathname.endsWith('/orders')) {
      return answer(orders && { orders, nextCursor: null })
    }
    if (pathname.endsWith('/history')) {
      const points = (prices ?? []).map((price, hour) => ({
        at: `2026-03-01T0${hour}:00:00.000Z`,
        price,
      }))
      return prices === null
        ? refused()
        : json({ symbol: 'ACME', range: '1D', points })
    }
    return answer(instruments && { instruments })
  })
}

const show = (ui: ReactNode) =>
  renderWith(
    ui,
    new QueryClient({ defaultOptions: { queries: { retry: false } } })
  )

const settled = () =>
  vi.waitFor(async () => {
    expect(fetchMock).toHaveBeenCalled()
    await Promise.all(fetchMock.mock.results.map(({ value }) => value))
  })

describe('what the customer holds of a share', () => {
  const figures = () =>
    screen
      .getAllByRole('term')
      .map((term) => [term.textContent, term.nextElementSibling?.textContent])

  it('is how many, what they cost and are worth, and what part of the total that is', async () => {
    world({ portfolio: portfolio() })
    show(<ShareHolding symbol="ACME" />)
    await screen.findByRole('heading', { name: 'You hold' })
    expect(figures()).toEqual([
      ['Shares', '2'],
      ['Average price', '$120.10'],
      ['Worth', '$256.80'],
      ['Gain', '+$16.60 (+6.91%)'],
      ['Of your total', '15.4%'],
    ])
    expect(screen.getByText('+$16.60').parentElement).toHaveClass(
      'text-positive'
    )
  })

  it.each([
    ['a loss', { cost: '300.00' }, '−$43.20 (−14.40%)'],
    ['neither', { cost: '256.80' }, '$0.00 (0.00%)'],
    ['a cost that is not known', { cost: null, averagePrice: null }, null],
    ['no price now', { value: null, price: null }, null],
    ['a rest that has cost no cent', { cost: '0.00', value: '0.00' }, null],
  ])('says what %s comes to', async (_, patch, gain) => {
    world({
      portfolio: portfolio({ positions: [dollars, { ...acme, ...patch }] }),
    })
    show(<ShareHolding symbol="ACME" />)
    await screen.findByRole('heading', { name: 'You hold' })
    const shown = new Map(figures() as [string, string][])
    expect(shown.get('Gain') ?? null).toBe(gain)
    // What one has cost is known without a price of now
    expect(shown.has('Average price')).toBe(!('averagePrice' in patch))
  })

  it('has what is set aside for an order, once there is some', async () => {
    world({
      portfolio: portfolio({
        positions: [dollars, { ...acme, locked: '1.500000' }],
      }),
    })
    show(<ShareHolding symbol="ACME" />)
    await screen.findByRole('heading', { name: 'You hold' })
    expect(figures()).toContainEqual(['Set aside', '1.5'])
  })

  it('is not there for a share the customer does not hold', async () => {
    world({ portfolio: portfolio() })
    show(<ShareHolding symbol="NOVA" />)
    await settled()
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it('says so when it did not load, so nobody thinks their shares are gone', async () => {
    world({ portfolio: null })
    show(<ShareHolding symbol="ACME" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This did not load.'
    )
    world({ portfolio: portfolio() })
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Worth')).toBeVisible()
  })
})

describe('the open orders of a share', () => {
  it('say what each is there to do, at what price and until when', async () => {
    world({
      orders: [
        order({
          type: 'limit',
          limitPrice: '120.0001',
          expiresAt: '2026-03-02T10:00:00.000Z',
        }),
        order({ id: 'two', side: 'sell' }),
      ],
    })
    show(<OpenOrders symbol="ACME" />)
    const [limit, market] = await screen.findAllByRole('link')
    expect(limit).toHaveTextContent('Buy 2 ACMEAt $120.0001 or better, until')
    expect(limit).toHaveAttribute('href', `/app/orders/${order().id}`)
    expect(market).toHaveTextContent('Sell 2 ACMEAt the market price')
    // Only the open ones of this share are asked for
    const { searchParams } = new URL(
      (fetchMock.mock.calls[0][0] as Request).url
    )
    expect(searchParams.get('group')).toBe('open')
    expect(searchParams.get('symbol')).toBe('ACME')
  })

  it('are not there without one, and say so when they did not load', async () => {
    world({ orders: [] })
    const { unmount } = show(<OpenOrders symbol="ACME" />)
    await settled()
    expect(screen.queryByRole('heading')).toBeNull()
    unmount()

    world({ orders: null })
    show(<OpenOrders symbol="ACME" />)
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Open orders' })).toBeVisible()
  })
})

describe('the latest orders under the list of shares', () => {
  it('say what was done and the dollars it moved, with the way to all of them', async () => {
    world({ orders: [filled({ id: 'one' }), order({ id: 'two' })] })
    show(<LatestOrders />)
    const [all, bought, open] = await screen.findAllByRole('link')
    expect(all).toHaveAttribute('href', '/app/orders')
    expect(bought).toHaveTextContent('Bought 2 ACME')
    expect(bought).toHaveTextContent('−$257.00')
    expect(open).toHaveTextContent('Buy 2 ACME')
    expect(open).not.toHaveTextContent('$')
  })

  it('are not there before the first, and say so when they did not load', async () => {
    world({ orders: [] })
    const { unmount } = show(<LatestOrders />)
    await settled()
    expect(screen.queryByRole('heading')).toBeNull()
    unmount()

    world({ orders: null })
    show(<LatestOrders />)
    expect(await screen.findByRole('alert')).toBeVisible()
  })
})

describe('the list of shares', () => {
  it('has each with its price, how far it moved in a day, and what is held of it', async () => {
    world({
      instruments: [
        instrument(),
        instrument({
          symbol: 'NOVA',
          name: 'Nova Grid Power',
          quote: quote({ symbol: 'NOVA', price: '99.0000' }),
        }),
      ],
      prices: ['100.0000', '101.0000'],
    })
    show(<InstrumentList />)
    await waitFor(() => expect(screen.getAllByText('%')).toHaveLength(2))
    const [up, down] = screen.getAllByText('%')
    expect(up).toHaveTextContent('+28.40%')
    expect(up).toHaveClass('text-positive')
    expect(down).toHaveTextContent('−1.00%')
    expect(down).toHaveClass('text-negative')
    const [held, other] = screen.getAllByRole('link')
    expect(held).toHaveAttribute('href', '/app/trade/ACME')
    expect(held).toHaveTextContent('Acme RoboticsYou hold 2 ACME$128.40')
    expect(other).toHaveTextContent('Nova Grid PowerNOVA$99.00−1.00%')
  })

  it('keeps the price where the line of the day did not load', async () => {
    world({ instruments: [instrument()], prices: null })
    const { container } = show(<InstrumentList />)
    expect(await screen.findByText('$128.40')).toBeVisible()
    // The place stays, and does not pulse on
    await vi.waitFor(() =>
      expect(
        container.querySelector('a .motion-safe\\:animate-pulse')
      ).toHaveClass('invisible')
    )
    expect(container.textContent).not.toContain('%')
  })

  it('says so when the prices did not load', async () => {
    world({ instruments: null })
    show(<InstrumentList />)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The prices did not load'
    )
  })
})
