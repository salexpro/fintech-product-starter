import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { OrdersList } from './OrdersList'
import type { ApiOrder } from './types'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const order = (index: number): ApiOrder => ({
  id: `0193a5b0-7c1e-7d3a-9f4e-0000000000${String(index).padStart(2, '0')}`,
  symbol: 'ACME',
  side: 'buy',
  type: 'market',
  quantity: '1.000000',
  filledQuantity: '1.000000',
  limitPrice: null,
  quotePrice: '128.4000',
  worstPrice: '130.9680',
  lockedAmount: '130.97',
  filledAmount: '128.40',
  state: 'filled',
  displayState: 'filled',
  group: 'done',
  reasonCode: null,
  reason: null,
  cancelRequested: false,
  expiresAt: null,
  createdAt: '2026-03-01T10:00:00.000Z',
  updatedAt: '2026-03-01T10:00:20.000Z',
  version: 3,
})

const page = (orders: ApiOrder[], nextCursor: string | null) =>
  new Response(JSON.stringify({ orders, nextCursor }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) => {
    const url = new URL((input as Request).url)
    return url.searchParams.get('cursor')
      ? page([order(3)], null)
      : page([order(1), order(2)], 'next')
  })
})

function renderList() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <OrdersList />
    </QueryClientProvider>
  )
}

describe('OrdersList', () => {
  it('renders the panel of each filter under its tab', async () => {
    renderList()
    await screen.findAllByRole('link')
    for (const tab of screen.getAllByRole('tab')) {
      const panel = document.getElementById(tab.getAttribute('aria-controls')!)
      expect(panel).toHaveAttribute('role', 'tabpanel')
    }
    expect(
      within(screen.getByRole('tabpanel')).getAllByRole('link')
    ).toHaveLength(2)
  })

  it('moves focus to the first new order when Show more loads the last page', async () => {
    renderList()
    await screen.findAllByRole('link')
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await waitFor(() => expect(screen.getAllByRole('link')).toHaveLength(3))
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getAllByRole('link')[2])
    )
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })
})
