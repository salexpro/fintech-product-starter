import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The customer pages that need a customer say so on the server, before
// any customer API is called: staff, and users whose customer role was
// taken away, get the same card the transfer pages show.

const access = vi.hoisted(() => ({
  customer: null as unknown,
}))
/** What a page reads for the customer before it is drawn. */
const read = vi.hoisted(() =>
  vi.fn(async () => ({ queries: [], mutations: [] }))
)

// The forms read the limits of the browser that asks
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => ({
    status: 'ready',
    session: {
      user: {
        id: 'user_1',
        name: 'Riley Chen',
        email: 'riley@example.org',
        twoFactorEnabled: true,
      },
    },
    roles: [],
    permissions: [],
  }),
}))
vi.mock('~server/pages/customer', () => ({
  getPageCustomer: async () => access.customer,
}))
vi.mock('~server/pages/home', () => ({ homeState: read }))
vi.mock('~server/pages/trade', () => ({ tradeState: read }))
vi.mock('~server/pages/share', () => ({ shareState: read }))
vi.mock('~server/pages/forms', () => ({ formState: read }))
vi.mock('~server/pages/ask', () => ({
  asks: async () => {
    await read()
    return null
  },
  firstPage: () => () => null,
}))
// A page hands them to what is mocked above
vi.mock('~app/api/v1/orders/route', () => ({ GET: read }))
vi.mock('~app/api/v1/transfers/route', () => ({ GET: read }))
vi.mock('~server/orders', () => ({ orderDetail: async () => null }))
vi.mock('~server/transfers', () => ({
  transferDetail: async () => null,
  listDestinations: async () => [],
  coolOffHours: () => 24,
}))
vi.mock('~server/eligibility', () => ({
  capabilitiesOf: async () =>
    Object.fromEntries(
      ['deposit', 'withdraw', 'convert', 'trade'].map((action) => [
        action,
        { allowed: true },
      ])
    ),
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
vi.mock('~components/trade/LatestOrders', () => ({
  LatestOrders: () => null,
}))
vi.mock('~components/trade/ShareCard', () => ({
  ShareCard: () => null,
}))
vi.mock('~components/trade/ShareHolding', () => ({
  ShareHolding: () => null,
}))
vi.mock('~components/trade/OpenOrders', () => ({
  OpenOrders: () => null,
}))
vi.mock('~components/trade/OrderForm', () => ({
  OrderForm: () => <p>order form</p>,
}))
vi.mock('~components/convert/ConvertPanel', () => ({
  ConvertPanel: () => <p>convert panel</p>,
}))
vi.mock('~components/transfers/TransferList', () => ({
  TransferList: () => <p>transfer list</p>,
}))
vi.mock('~components/transfers/TransferStatusView', () => ({
  TransferStatusView: () => <p>transfer view</p>,
}))
vi.mock('~components/transfers/DepositForm', () => ({
  DepositForm: () => <p>deposit form</p>,
}))
vi.mock('~components/transfers/WithdrawForm', () => ({
  WithdrawForm: () => <p>withdraw form</p>,
}))
vi.mock('~components/transfers/DestinationsCard', () => ({
  DestinationsCard: () => null,
}))
vi.mock('~components/transfers/LatestTransfers', () => ({
  LatestTransfers: () => null,
}))
vi.mock('~components/balances/TotalCard', () => ({
  TotalCard: () => <p>total card</p>,
}))
vi.mock('~components/balances/HoldingsCard', () => ({
  HoldingsCard: () => null,
}))
vi.mock('~components/activity/LatestActivity', () => ({
  LatestActivity: () => null,
}))
vi.mock('~components/onboarding/OnboardingFlow', () => ({
  OnboardingFlow: () => <p>onboarding flow</p>,
}))
vi.mock('~components/onboarding/SetupCard', () => ({
  SetupCard: () => null,
}))
// Asked only for a customer, which a test here makes with no database
vi.mock('~server/db/client', () => ({ getDb: () => ({}) }))
vi.mock('~server/onboarding/view', () => ({
  onboardingStatusOfCustomer: async () => null,
  onboardingViewOf: async () => ({}),
}))

import ConvertPage from './convert/page'
import DepositPage from './deposit/page'
import OnboardingPage from './onboarding/page'
import OrderPage from './orders/[orderId]/page'
import OrdersPage from './orders/page'
import HomePage from './page'
import SharePage from './trade/[symbol]/page'
import TradePage from './trade/page'
import TransferPage from './transfers/[transferId]/page'
import TransfersPage from './transfers/page'
import WithdrawPage from './withdraw/page'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const withParams = (params: Record<string, string>) =>
  ({ params: Promise.resolve(params) }) as never

const pages: [string, () => Promise<ReactElement | null>, string][] = [
  ['home', () => HomePage(), 'total card'],
  ['onboarding', () => OnboardingPage(), 'onboarding flow'],
  ['transfers', () => TransfersPage(), 'transfer list'],
  [
    'transfer',
    () => TransferPage(withParams({ transferId: ID })),
    'transfer view',
  ],
  ['deposit', () => DepositPage(), 'deposit form'],
  ['withdraw', () => WithdrawPage(), 'withdraw form'],
  ['orders', () => OrdersPage(), 'orders list'],
  ['order', () => OrderPage(withParams({ orderId: ID })), 'order detail'],
  ['trade', () => TradePage(), 'instrument list'],
  ['share', () => SharePage(withParams({ symbol: 'ACME' })), 'order form'],
  [
    'convert',
    () => ConvertPage({ searchParams: Promise.resolve({}) } as never),
    'convert panel',
  ],
]

/** A page as the layout holds it: inside the query cache. */
const show = async (page: () => Promise<ReactElement | null>) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      {await page()}
    </QueryClientProvider>
  )

beforeEach(() => {
  access.customer = null
  read.mockClear()
})

// Worded for staff, who never had a customer account, and for a person
// whose customer role was taken away, who did
const TITLE = 'This sign-in has no access to a customer account'

describe.each(pages)('the %s page', (_, page, shown) => {
  it('says there is no access to a customer account, and shows nothing that calls the API', async () => {
    await show(page)
    expect(screen.getByText(TITLE)).toBeVisible()
    const support = screen.getByRole('link', { name: 'ask support' })
    expect(support).toHaveAttribute('href', 'mailto:support@example.org')
    expect(support.closest('p')).toHaveTextContent(
      /If you had a customer account, ask support\./
    )
    // Nothing that speaks only to staff
    expect(screen.queryByText(/staff/i)).toBeNull()
    expect(screen.queryByText(shown)).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it('shows its content to a customer', async () => {
    access.customer = { id: 'cust_1', verifiedAt: new Date() }
    await show(page)
    expect(screen.getByText(shown)).toBeVisible()
    expect(screen.queryByText(TITLE)).toBeNull()
  })
})
