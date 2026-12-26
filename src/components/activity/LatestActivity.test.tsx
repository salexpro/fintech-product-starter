import { QueryClient } from '@tanstack/react-query'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { portfolioQueryKey } from '~components/balances/portfolio-queries'
import type { ApiConversion } from '~components/convert/types'
import { filled, order } from '~components/trade/test-orders'
import type { ApiOrder } from '~components/trade/types'
import {
  json,
  problem,
  renderWith,
  transfer,
} from '~components/transfers/test-helpers'
import type { ApiTransfer } from '~components/transfers/transfer-queries'
import { POLL_FAST_MS } from '~lib/api/polling'

import { LatestActivity } from './LatestActivity'

const NOW = new Date('2026-03-01T10:00:30.000Z')
const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const conversion: ApiConversion = {
  id: 'c0000000-0000-4000-8000-000000000001',
  direction: 'mint',
  from: 'USD',
  to: 'ACUSD',
  usdAmount: '50.00',
  acusdAmount: '50.000000',
  state: 'confirmed',
  displayState: 'confirmed',
  reasonCode: null,
  reason: null,
  createdAt: '2026-02-27T10:00:00.000Z',
  updatedAt: '2026-02-27T10:00:00.000Z',
  version: 3,
}

interface Lists {
  transfers?: ApiTransfer[] | (() => Response)
  orders?: ApiOrder[] | (() => Response)
  conversions?: ApiConversion[] | (() => Response)
}

/** What each of the three routes answers. Nothing at all by default. */
function answers(lists: Lists) {
  fetchMock.mockImplementation(async (request) => {
    const { pathname } = new URL((request as Request).url)
    const name = pathname.split('/').at(-1) as keyof Lists
    const list = lists[name] ?? []
    return typeof list === 'function'
      ? list()
      : json({ [name]: list, nextCursor: null })
  })
}

const asksFor = (name: keyof Lists) =>
  fetchMock.mock.calls.filter(([request]) =>
    (request as Request).url.includes(`/${name}`)
  ).length

const show = () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const refreshed = vi.spyOn(client, 'invalidateQueries')
  return { refreshed, ...renderWith(<LatestActivity />, client) }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(NOW)
})
afterEach(() => vi.useRealTimers())

describe('LatestActivity', () => {
  it('has transfers, orders and conversions in one list, each a link to its page', async () => {
    const deposit = transfer({
      state: 'completed',
      final: true,
      createdAt: '2026-02-28T10:00:00.000Z',
    })
    answers({
      transfers: [deposit],
      orders: [filled()],
      conversions: [conversion],
    })
    show()
    await screen.findByText('Deposit')
    // The first link leads to all transfers
    const rows = screen
      .getAllByRole('link')
      .slice(1)
      .map((row) => [
        row.getAttribute('href'),
        row.lastElementChild?.textContent,
        // The space before the dot is one that does not break
        row.textContent?.replace(/\s+/g, ' '),
      ])
    expect(rows).toEqual([
      [
        `/app/orders/${filled().id}`,
        '−$257.00',
        expect.stringContaining('Bought 2 ACMEAcme Robotics · Today'),
      ],
      [
        `/app/transfers/${deposit.id}`,
        '+$25.00',
        expect.stringContaining('DepositEveryday checking · Yesterday'),
      ],
      [
        `/app/convert?conversion=${conversion.id}`,
        '$50.00',
        expect.stringContaining('Dollars to ACUSDConversion · Feb 27'),
      ],
    ])
  })

  it('says where a movement stands in the place of when, while it is not done', async () => {
    answers({
      transfers: [transfer({ kind: 'withdrawal', state: 'in_review' })],
      orders: [order()],
    })
    show()
    const withdrawal = (await screen.findByText('Withdrawal')).closest('a')!
    expect(withdrawal).toHaveTextContent('Everyday checking · In review')
    expect(withdrawal).toHaveTextContent('−$25.00')
    // Nothing has filled: an estimate would look like money that moved
    const open = screen.getByText(/^Buy/).closest('a')!
    expect(open).toHaveTextContent('Buy 2 ACMEAcme Robotics · Open')
    expect(open).not.toHaveTextContent('$')
  })

  it('strikes through the amount of a deposit that went back', async () => {
    answers({ transfers: [transfer({ state: 'returned', final: true })] })
    show()
    expect(await screen.findByText('+$25.00')).toHaveClass('line-through')
  })

  it('asks again while something on it moves, and only for that list', async () => {
    answers({
      transfers: [transfer()],
      orders: [filled()],
      conversions: [conversion],
    })
    show()
    await screen.findByText('Deposit')
    await act(() => vi.advanceTimersByTimeAsync(POLL_FAST_MS * 2 + 100))
    expect(asksFor('transfers')).toBe(3)
    expect(asksFor('orders')).toBe(1)
    expect(asksFor('conversions')).toBe(1)

    answers({ transfers: [transfer({ state: 'completed', final: true })] })
    await act(() => vi.advanceTimersByTimeAsync(POLL_FAST_MS))
    await waitFor(() => expect(screen.queryByText('Processing')).toBeNull())
    const asked = asksFor('transfers')
    await act(() => vi.advanceTimersByTimeAsync(POLL_FAST_MS * 5))
    expect(asksFor('transfers')).toBe(asked)
  })

  it('has the total asked for again when a movement goes on, and only then', async () => {
    answers({ transfers: [transfer()] })
    const { refreshed } = show()
    await screen.findByText('Deposit')
    await act(() => vi.advanceTimersByTimeAsync(POLL_FAST_MS * 2 + 100))
    expect(refreshed).not.toHaveBeenCalled()

    answers({ transfers: [transfer({ state: 'completed', final: true })] })
    await act(() => vi.advanceTimersByTimeAsync(POLL_FAST_MS))
    await waitFor(() => expect(screen.queryByText('Processing')).toBeNull())
    expect(refreshed.mock.calls).toEqual([[{ queryKey: portfolioQueryKey }]])
  })

  it('says so before the first movement, without a link to an empty list', async () => {
    answers({})
    show()
    expect(await screen.findByText('Nothing yet')).toBeVisible()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('says so when one of the three did not load, and asks for that one again', async () => {
    answers({
      transfers: [transfer()],
      orders: () => problem(503, 'SERVICE_UNAVAILABLE'),
    })
    show()
    // Two lists of three would leave a person looking for their order
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This did not load'
    )
    expect(screen.queryByRole('listitem')).toBeNull()

    const before = asksFor('conversions')
    answers({ transfers: [transfer()], orders: [filled()] })
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findAllByRole('listitem')).toHaveLength(2)
    expect(asksFor('conversions')).toBe(before)
  })
})
