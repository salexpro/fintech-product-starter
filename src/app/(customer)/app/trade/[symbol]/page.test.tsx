import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Capability } from '~domain/eligibility/capabilities'

const state = vi.hoisted(() => ({
  trade: { allowed: true } as Capability,
  market: 'mock',
  read: vi.fn<(...asked: unknown[]) => Promise<object>>(async () => ({
    queries: [],
    mutations: [],
  })),
}))

vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => ({
    status: 'ready',
    session: { user: { id: 'user_1' } },
  }),
}))
vi.mock('~server/pages/customer', () => ({
  getPageCustomer: async () => ({ id: 'cust_1', kind: 'person' }),
}))
vi.mock('~server/pages/share', () => ({ shareState: state.read }))
vi.mock('~server/eligibility', () => ({
  capabilitiesOf: async () => ({ trade: state.trade }),
}))
vi.mock('~server/db/client', () => ({ getDb: () => ({}) }))
vi.mock('~server/providers/marketData', () => ({
  marketDataProvider: { selected: () => state.market },
}))
vi.mock('~components/trade/ShareCard', () => ({
  ShareCard: ({ isSimulated }: { isSimulated: boolean }) => (
    <p>the price and its chart{isSimulated && ', simulated'}</p>
  ),
}))
vi.mock('~components/trade/OrderForm', () => ({
  OrderForm: () => <p>the order form</p>,
}))
vi.mock('~components/trade/ShareHolding', () => ({
  ShareHolding: () => <p>what is held</p>,
}))
vi.mock('~components/trade/OpenOrders', () => ({
  OpenOrders: () => <p>the open orders</p>,
}))

import SharePage from './page'

const page = (symbol: string) =>
  SharePage({
    params: Promise.resolve({ symbol }),
  } as never) as Promise<ReactElement>
const show = async (symbol: string) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      {await page(symbol)}
    </QueryClientProvider>
  )

beforeEach(() => {
  state.trade = { allowed: true }
  state.market = 'mock'
  state.read.mockClear()
})

describe('the page of one share', () => {
  it('is named after the share, and has the form right after the chart', async () => {
    await show('ACME')
    expect(
      screen.getByRole('heading', { level: 1, name: /Acme Robotics\s*ACME/ })
    ).toBeVisible()
    const [chart, form, held, open] = screen.getAllByText(/^(the|what) /)
    expect([chart, form, held, open].map((part) => part.textContent)).toEqual([
      'the price and its chart, simulated',
      'the order form',
      'what is held',
      'the open orders',
    ])
    expect(state.read.mock.calls[0][2]).toMatchObject({ symbol: 'ACME' })
  })

  it('does not call the prices of a real vendor simulated', async () => {
    state.market = 'a-vendor'
    await show('ACME')
    expect(screen.getByText(/^the price/)).toHaveTextContent(
      /^the price and its chart$/
    )
  })

  it('says why the form is closed, with the way to open it', async () => {
    state.trade = { allowed: false, reason: 'IDENTITY_NOT_VERIFIED' }
    await show('ACME')
    expect(
      screen.getByRole('link', { name: 'Verify your identity' })
    ).toHaveAttribute('href', '/app/onboarding')
    // It stands over the form, which stays
    expect(screen.getByText('the order form')).toBeVisible()
  })

  it('has no notice for somebody who may trade', async () => {
    await show('ACME')
    expect(screen.getAllByRole('link').map((l) => l.textContent)).toEqual([
      'All shares',
    ])
  })

  it('does not exist for a symbol nobody trades here', async () => {
    await expect(page('NOPE')).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404')
    expect(state.read).not.toHaveBeenCalled()
  })
})
