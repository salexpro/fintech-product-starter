import { render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The customer pages that need a customer say so on the server, before
// any customer API is called: staff, and users whose customer role was
// taken away, get the same card the transfer pages show.

const access = vi.hoisted(() => ({
  customer: null as unknown,
}))

vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => ({
    status: 'ready',
    session: { user: { id: 'user_1', name: 'Riley Staff' } },
    permissions: [],
  }),
}))
vi.mock('~server/pages/customer', () => ({
  getPageCustomer: async () => access.customer,
}))
// Each of these calls a customer API on mount
vi.mock('~components/trade/OrdersList', () => ({
  OrdersList: () => <p>orders list</p>,
}))
vi.mock('~components/trade/OrderDetail', () => ({
  OrderDetail: () => <p>order detail</p>,
}))
vi.mock('~components/trade/InstrumentList', () => ({
  InstrumentList: () => <p>instrument list</p>,
}))
vi.mock('~components/trade/QuoteCard', () => ({
  QuoteCard: () => <p>quote card</p>,
}))
vi.mock('~components/trade/OrderForm', () => ({
  OrderForm: () => <p>order form</p>,
}))
vi.mock('~components/convert/ConvertPanel', () => ({
  ConvertPanel: () => <p>convert panel</p>,
}))

import ConvertPage from './convert/page'
import OrderPage from './orders/[orderId]/page'
import OrdersPage from './orders/page'
import TradePage from './trade/page'
import InstrumentPage from './trade/[symbol]/page'

const pages: [string, () => Promise<ReactElement | null>, string][] = [
  ['orders', () => OrdersPage(), 'orders list'],
  [
    'order',
    () =>
      OrderPage({
        params: Promise.resolve({
          orderId: '0f8fad5b-d9cb-469f-a165-70867728950e',
        }),
      } as never),
    'order detail',
  ],
  ['trade', () => TradePage(), 'instrument list'],
  [
    'a share',
    () =>
      InstrumentPage({
        params: Promise.resolve({ symbol: 'ACME' }),
      } as never),
    'order form',
  ],
  [
    'convert',
    () => ConvertPage({ searchParams: Promise.resolve({}) } as never),
    'convert panel',
  ],
]

beforeEach(() => {
  access.customer = null
})

describe.each(pages)('the %s page', (_, page, shown) => {
  it('says there is no customer account, and shows nothing that calls the API', async () => {
    render((await page())!)
    expect(
      screen.getByText('This sign-in has no customer account')
    ).toBeVisible()
    expect(screen.queryByText(shown)).toBeNull()
  })

  it('shows its content to a customer', async () => {
    access.customer = { id: 'cust_1' }
    render((await page())!)
    expect(screen.getByText(shown)).toBeVisible()
    expect(
      screen.queryByText('This sign-in has no customer account')
    ).toBeNull()
  })
})
