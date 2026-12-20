import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import type { ReactNode } from 'react'

import { fakeBrowser } from '~test/support/fake-navigation'

import { JournalDetail } from './JournalDetail'
import { JournalsList } from './JournalsList'
import { LedgerHealthPanel } from './LedgerHealthPanel'
import type { Journal, JournalSummary, LedgerHealth } from './ledger-query'

vi.mock('next/navigation', async () =>
  (await import('~test/support/fake-navigation')).navigationModule()
)

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

const CUSTOMER = 'cust:c0ffee00-0000-4000-8000-000000000001'
const JOURNAL_ID = '1d2f3a44-0000-4000-8000-000000000001'

const journal = (n: number, kind = 'deposit.settled'): JournalSummary => ({
  id: `1d2f3a44-0000-4000-8000-${String(n).padStart(12, '0')}`,
  kind,
  reference: `b5d7c1e2-0000-4000-8000-${String(n).padStart(12, '0')}`,
  postedAt: '2026-03-02T09:00:00.000Z',
  memo: null,
  reversesJournalId: null,
  amounts: [{ asset: 'USD', amount: `${n}00.00` }],
})

const healthy: LedgerHealth = {
  balanced: true,
  summary:
    'The ledger balances, and every cached balance agrees with its entries.',
  assetImbalances: [],
  unbalancedJournals: [],
  balanceMismatches: [],
}

const drifted: LedgerHealth = {
  balanced: false,
  summary:
    'The ledger does not agree with itself: 1 cached balance disagrees with the entries. Something wrote to the ledger tables without posting a journal. Find it before anything else.',
  assetImbalances: [],
  unbalancedJournals: [],
  balanceMismatches: [
    {
      account: { code: CUSTOMER, name: 'Customer' },
      asset: 'USD',
      bucket: { code: 'available', name: 'Available' },
      cached: '250.01',
      entries: '250.00',
      description: `The cache says ${CUSTOMER} holds 250.01 USD in Available, and its entries add up to 250.00 USD.`,
    },
  ],
}

let responses: Record<string, { status: number; body: unknown }> = {}
const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fakeBrowser.reset('/ops/ledger')
  responses = {
    '/api/ops/v1/ledger/journals?': {
      status: 200,
      body: { journals: [journal(1), journal(2)], nextCursor: null },
    },
  }
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) => {
    const url = new URL((input as Request).url)
    const found = responses[`${url.pathname}?${url.searchParams}`] ?? {
      status: 500,
      body: {
        type: 'about:blank',
        title: 'Server error',
        status: 500,
        code: 'INTERNAL_ERROR',
        detail: 'Something went wrong on the server.',
      },
    }
    return new Response(JSON.stringify(found.body), {
      status: found.status,
      headers: {
        'content-type':
          found.status < 400 ? 'application/json' : 'application/problem+json',
      },
    })
  })
})
afterEach(() => fakeBrowser.restore())

function renderWith(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
}

describe('LedgerHealthPanel', () => {
  it('says the ledger balances', async () => {
    responses['/api/ops/v1/ledger/health?'] = { status: 200, body: healthy }
    renderWith(<LedgerHealthPanel />)
    expect(await screen.findByText('Balanced')).toBeVisible()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('names each balance the cache holds that the entries disagree with', async () => {
    responses['/api/ops/v1/ledger/health?'] = { status: 200, body: drifted }
    renderWith(<LedgerHealthPanel />)
    expect(await screen.findByText('Not balanced')).toBeVisible()
    const table = screen.getByRole('table')
    expect(within(table).getByText('$250.01')).toBeVisible()
    expect(within(table).getByText('$250.00')).toBeVisible()
    expect(within(table).getByRole('link', { name: CUSTOMER })).toHaveAttribute(
      'href',
      `/ops/ledger?account=${encodeURIComponent(CUSTOMER)}`
    )
  })

  it('checks again when asked', async () => {
    responses['/api/ops/v1/ledger/health?'] = { status: 200, body: healthy }
    renderWith(<LedgerHealthPanel />)
    await screen.findByText('Balanced')
    responses['/api/ops/v1/ledger/health?'] = { status: 200, body: drifted }
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await screen.findByText('Not balanced')).toBeVisible()
  })
})

describe('JournalsList', () => {
  it('lists journals with what each moved, linking to each', async () => {
    renderWith(<JournalsList />)
    expect(await screen.findByText('$100.00')).toBeVisible()
    const links = within(screen.getByRole('table')).getAllByRole('link')
    expect(links[0]).toHaveAttribute('href', `/ops/ledger/${journal(1).id}`)
  })

  it('shows amounts as the rest of the console does: grouped, with the decimals the asset shows', async () => {
    responses['/api/ops/v1/ledger/journals?'] = {
      status: 200,
      body: {
        journals: [
          { ...journal(1), amounts: [{ asset: 'USD', amount: '1800.00' }] },
          {
            ...journal(2, 'withdrawal.settled'),
            amounts: [{ asset: 'ACUSD', amount: '25.000000' }],
          },
          {
            ...journal(3, 'trade.buy.filled'),
            // A fill moves shares and dollars: one amount an asset
            amounts: [
              { asset: 'ACME', amount: '2.000000' },
              { asset: 'USD', amount: '250.63' },
            ],
          },
          {
            ...journal(4, 'withdrawal.locked'),
            // Never rounded: every decimal the ledger holds
            amounts: [{ asset: 'ACUSD', amount: '0.000001' }],
          },
        ],
        nextCursor: null,
      },
    }
    renderWith(<JournalsList />)
    const table = within(await screen.findByRole('table'))
    expect(table.getByText('$1,800.00')).toBeVisible()
    expect(table.getByText('25.00 ACUSD')).toBeVisible()
    expect(table.getByText('2 ACME')).toBeVisible()
    expect(table.getByText('$250.63')).toBeVisible()
    expect(table.getByText('0.000001 ACUSD')).toBeVisible()
  })

  it('keeps the kind in the URL and asks the server for it', async () => {
    responses['/api/ops/v1/ledger/journals?kind=withdrawal'] = {
      status: 200,
      body: { journals: [], nextCursor: null },
    }
    renderWith(<JournalsList />)
    await screen.findByText('$100.00')

    await userEvent.click(screen.getByRole('combobox', { name: 'Kind' }))
    await userEvent.click(
      await screen.findByRole('option', { name: 'Withdrawals' })
    )

    expect(fakeBrowser.search).toBe('kind=withdrawal')
    expect(
      await screen.findByText('No journal matches these filters')
    ).toBeVisible()
  })

  it('shows the account from a link, and drops it on request', async () => {
    responses[
      `/api/ops/v1/ledger/journals?account=${encodeURIComponent(CUSTOMER)}`
    ] = { status: 200, body: { journals: [journal(3)], nextCursor: null } }
    fakeBrowser.reset('/ops/ledger', `account=${encodeURIComponent(CUSTOMER)}`)
    renderWith(<JournalsList />)

    expect(await screen.findByText('$300.00')).toBeVisible()
    expect(screen.getByText(CUSTOMER)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Every account' }))
    expect(fakeBrowser.search).toBe('')
    expect(await screen.findByText('$100.00')).toBeVisible()
  })

  it('says nothing was posted when the ledger is empty', async () => {
    responses['/api/ops/v1/ledger/journals?'] = {
      status: 200,
      body: { journals: [], nextCursor: null },
    }
    renderWith(<JournalsList />)
    expect(await screen.findByText('Nothing was posted yet')).toBeVisible()
  })

  it('shows an error with a retry when the list does not load', async () => {
    fakeBrowser.reset('/ops/ledger', 'reference=missing-ref')
    renderWith(<JournalsList />)
    expect(await screen.findByText('The journals did not load')).toBeVisible()
    expect(screen.getByRole('button', { name: /Try again/ })).toBeVisible()
  })

  it('follows Back to the filters before', async () => {
    responses['/api/ops/v1/ledger/journals?reference=ref-1'] = {
      status: 200,
      body: { journals: [journal(4)], nextCursor: null },
    }
    renderWith(<JournalsList />)
    await screen.findByText('$100.00')
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Reference' }),
      'ref-1{Enter}'
    )
    expect(await screen.findByText('$400.00')).toBeVisible()
    act(() => fakeBrowser.back())
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Reference' })).toHaveValue('')
    )
  })
})

describe('JournalDetail', () => {
  const detail: Journal = {
    id: JOURNAL_ID,
    kind: 'deposit.initiated',
    reference: 'b5d7c1e2-0000-4000-8000-000000000009',
    postedAt: '2026-03-02T09:00:00.000Z',
    memo: null,
    reversesJournalId: null,
    reversedBy: '1d2f3a44-0000-4000-8000-000000000002',
    entries: [
      {
        account: {
          code: 'plat:bank',
          name: 'Cash at the partner bank',
          kind: 'platform',
          customerId: null,
        },
        bucket: { code: 'pending', name: 'Pending' },
        asset: 'USD',
        amount: '42.50',
        side: 'debit',
      },
      {
        account: {
          code: CUSTOMER,
          name: 'Customer',
          kind: 'customer',
          customerId: 'c0ffee00-0000-4000-8000-000000000001',
        },
        bucket: { code: 'pending', name: 'Pending' },
        asset: 'USD',
        amount: '42.50',
        side: 'credit',
      },
    ],
  }

  it('shows the entries in words, each linking to its account, and what undid it', async () => {
    responses[`/api/ops/v1/ledger/journals/${JOURNAL_ID}?`] = {
      status: 200,
      body: detail,
    }
    renderWith(<JournalDetail journalId={JOURNAL_ID} />)
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'deposit.initiated',
      })
    ).toBeVisible()
    const table = screen.getByRole('table')
    expect(within(table).getByText('Cash at the partner bank')).toBeVisible()
    expect(within(table).getAllByText('$42.50')).toHaveLength(2)
    expect(within(table).getAllByRole('link')[0]).toHaveAttribute(
      'href',
      '/ops/ledger?account=plat%3Abank'
    )
    expect(
      screen.getByRole('link', { name: detail.reversedBy! })
    ).toHaveAttribute('href', `/ops/ledger/${detail.reversedBy}`)
  })

  it('says when there is no such journal', async () => {
    responses[`/api/ops/v1/ledger/journals/${JOURNAL_ID}?`] = {
      status: 404,
      body: {
        type: 'about:blank',
        title: 'Not Found',
        status: 404,
        code: 'NOT_FOUND',
        detail: 'There is no journal with this id.',
      },
    }
    renderWith(<JournalDetail journalId={JOURNAL_ID} />)
    expect(await screen.findByText('There is no such journal')).toBeVisible()
  })
})
