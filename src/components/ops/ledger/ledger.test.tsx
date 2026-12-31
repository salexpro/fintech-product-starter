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
import { rowsOf } from '~test/support/table-rows'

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

  it('says nothing of a comparison when the ledger is in Postgres', async () => {
    responses['/api/ops/v1/ledger/health?'] = { status: 200, body: drifted }
    renderWith(<LedgerHealthPanel />)
    const table = await screen.findByRole('table')
    expect(
      within(table).getByRole('columnheader', { name: 'In the cache' })
    ).toBeVisible()
    expect(document.body).not.toHaveTextContent('TigerBeetle')
    expect(document.body).not.toHaveTextContent('compared')
  })

  it('says which store holds the balances, and that nothing was compared yet', async () => {
    responses['/api/ops/v1/ledger/health?'] = {
      status: 200,
      body: {
        ...drifted,
        summary: '1 balance in TigerBeetle disagrees with the entries.',
        tigerBeetle: { comparedAt: null, differences: [] },
      },
    }
    renderWith(<LedgerHealthPanel />)
    expect(
      await screen.findByText(/The balances are in TigerBeetle/)
    ).toHaveTextContent('The two have not been compared yet.')
    const table = screen.getByRole('table')
    expect(
      within(table).getByRole('columnheader', { name: 'In TigerBeetle' })
    ).toBeVisible()
    expect(document.body).not.toHaveTextContent('cache')
  })

  it('lists the differences with what to do, and links to a record that is there', async () => {
    const found = (kind: string, n: number, isStuck: boolean) => ({
      kind,
      reference: `b5d7c1e2-0000-4000-8000-${String(n).padStart(12, '0')}`,
      foundAt: '2026-03-02T09:00:00.000Z',
      isStuck,
    })
    const body: LedgerHealth = {
      ...healthy,
      balanced: false,
      tigerBeetle: {
        comparedAt: '2026-03-02T09:20:00.000Z',
        differences: [
          {
            type: 'only_in_tigerbeetle',
            description: 'Postgres has no record of it.',
            whatToDo: 'Look for a dead event.',
            count: 1,
            journals: [found('withdrawal.settled', 1, true)],
          },
          {
            type: 'orphaned_lock',
            description: 'A request was lost.',
            whatToDo: 'Nothing.',
            count: 120,
            journals: [found('trade.buy.locked', 2, false)],
          },
        ],
      },
    }
    responses['/api/ops/v1/ledger/health?'] = { status: 200, body }
    renderWith(<LedgerHealthPanel />)

    // Right under the title of the page, so a level is not skipped
    const heading = await screen.findByRole('heading', {
      level: 2,
      name: 'Only in TigerBeetle: 1 journal',
    })
    expect(heading).toBeVisible()
    expect(screen.getByText('Look for a dead event.')).toBeVisible()
    const [settled, lock] = screen.getAllByRole('table')
    expect(within(settled).getByText('Needs a person')).toBeVisible()
    expect(within(settled).getByRole('link')).toHaveAttribute(
      'href',
      '/ops/ledger?reference=b5d7c1e2-0000-4000-8000-000000000001'
    )

    expect(
      screen.getByRole('heading', {
        name: 'Locked for a lost request: 120 journals',
      })
    ).toBeVisible()
    expect(screen.getAllByText('Only the oldest are listed.')).toHaveLength(1)
    expect(within(lock).getByText('Just found')).toBeVisible()
    expect(within(lock).queryByRole('link')).toBeNull()
  })

  it('names the asset and the journal that do not balance, under the title of the page', async () => {
    responses['/api/ops/v1/ledger/health?'] = {
      status: 200,
      body: {
        ...drifted,
        balanceMismatches: [],
        assetImbalances: [{ asset: 'USD', net: '-0.01' }],
        unbalancedJournals: [{ journalId: 'j-1', asset: 'USD', net: '-0.01' }],
      },
    }
    renderWith(<LedgerHealthPanel />)
    const headings = await screen.findAllByRole('heading', { level: 2 })
    expect(headings.map((heading) => heading.textContent)).toEqual([
      'Assets that do not balance',
      'Journals that do not balance',
    ])
    expect(screen.getByText(/^Every USD entry together/)).toHaveTextContent(
      /comes to .\$0\.01, not zero\./
    )
    expect(screen.getByRole('link', { name: 'j-1' })).toHaveAttribute(
      'href',
      '/ops/ledger/j-1'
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
    const [headings, ...journals] = rowsOf(await screen.findByRole('table'))
    expect(headings.slice(1, 3)).toEqual(['Amount', 'Against'])
    expect(journals.map((row) => row.slice(1, 3))).toEqual([
      ['$1,800.00', ''],
      ['25.00 ACUSD', ''],
      // The dollars first, and what they moved against
      ['$250.63', '2 ACME'],
      ['0.000001 ACUSD', ''],
    ])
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

  it('says what it was and how much, its entries in words, each linking to its account, and what undid it', async () => {
    responses[`/api/ops/v1/ledger/journals/${JOURNAL_ID}?`] = {
      status: 200,
      body: detail,
    }
    renderWith(<JournalDetail journalId={JOURNAL_ID} />)
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      /^Deposit initiated, \$42\.50$/
    )
    // Its code stands beside its words, and not alone
    expect(screen.getByRole('region', { name: 'Journal' })).toHaveTextContent(
      /KindDeposit initiated deposit\.initiated/
    )
    const table = screen.getByRole('table')
    expect(within(table).getByText('Cash at the partner bank')).toBeVisible()
    // The test DOM has no layout: these are the classes that would cut it
    expect(within(table).getByText('Cash at the partner bank')).not.toHaveClass(
      'sm:truncate'
    )
    expect(within(table).getByText('Cash at the partner bank')).not.toHaveClass(
      'sm:whitespace-nowrap'
    )
    expect(within(table).getAllByText('$42.50')).toHaveLength(2)
    expect(within(table).getAllByRole('link')[0]).toHaveAttribute(
      'href',
      '/ops/ledger?account=plat%3Abank'
    )
    expect(
      screen.getByRole('link', { name: 'Every journal of this record' })
    ).toHaveAttribute('href', `/ops/ledger?reference=${detail.reference}`)
    expect(
      screen.getByRole('link', { name: 'The journal that undid it' })
    ).toHaveAttribute('href', `/ops/ledger/${detail.reversedBy}`)
    expect(
      screen.queryByRole('link', { name: 'The journal it undoes' })
    ).toBeNull()
  })

  it('names no amount for a journal that has more than one', async () => {
    const [bank, customer] = detail.entries
    responses[`/api/ops/v1/ledger/journals/${JOURNAL_ID}?`] = {
      status: 200,
      body: {
        ...detail,
        entries: [
          bank,
          { ...customer, amount: '40.00' },
          { ...customer, amount: '2.50', bucket: bank.bucket },
        ],
      },
    }
    renderWith(<JournalDetail journalId={JOURNAL_ID} />)
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      /^Deposit initiated$/
    )
    // Two lines of one customer, and one way to their page
    expect(
      screen.getByRole('link', { name: 'Open the customer' })
    ).toHaveAttribute('href', `/ops/customers/${customer.account.customerId}`)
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
