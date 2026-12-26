import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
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

import { fakeBrowser } from '~test/support/fake-navigation'
import { rowsOf } from '~test/support/table-rows'

import { OrdersList } from './OrdersList'
import type { OpsOrderSummary } from './orders-query'

vi.mock('next/navigation', async () =>
  (await import('~test/support/fake-navigation')).navigationModule()
)

// Radix asks the browser for these, and the test DOM does not have them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

const CUSTOMER = 'c0ffee00-0000-4000-8000-000000000001'

const summary = (
  n: number,
  stuck: OpsOrderSummary['stuck'] = 'polling_ended'
): OpsOrderSummary => ({
  id: `0b9f8a52-4c11-4f7e-9d0a-${String(n).padStart(12, '0')}`,
  customerId: CUSTOMER,
  customerName: 'Jordan Lee',
  symbol: 'NOVA',
  side: 'buy',
  type: 'limit',
  quantity: `${n}.500000`,
  filledQuantity: '0.000000',
  limitPrice: '10.0000',
  worstPrice: '10.0000',
  lockedAmount: '15.00',
  filledAmount: '0.00',
  state: 'submitted',
  reasonCode: null,
  cancelRequested: false,
  attempt: 40,
  nextAttemptAt: '2026-03-02T09:00:00.000Z',
  pollingEndsAt: '2026-03-04T09:00:00.000Z',
  stuck,
  expiresAt: '2026-03-03T09:00:00.000Z',
  createdAt: '2026-03-02T09:00:00.000Z',
  updatedAt: '2026-03-02T09:00:00.000Z',
  version: 3,
})

/** The pages the server has, by the query string of the request. */
let pages: Record<
  string,
  { orders: OpsOrderSummary[]; nextCursor: string | null }
>

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

/** The query strings the screen asked for, in order. */
const asked = () =>
  fetchMock.mock.calls.map(([input]) => new URL((input as Request).url).search)

beforeEach(() => {
  fakeBrowser.reset('/ops/orders')
  pages = {
    '?view=stuck': { orders: [summary(1), summary(2)], nextCursor: 'page-2' },
    '?view=stuck&cursor=page-2': { orders: [summary(3)], nextCursor: null },
    '?view=all': {
      orders: [summary(4, null), summary(1)],
      nextCursor: null,
    },
  }
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) => {
    const page = pages[new URL((input as Request).url).search]
    return new Response(
      JSON.stringify(page ?? { orders: [], nextCursor: null }),
      { headers: { 'content-type': 'application/json' } }
    )
  })
})

afterEach(() => fakeBrowser.restore())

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

describe('OrdersList: the views', () => {
  it('opens on the stuck orders, each linking to its page with why it is stuck', async () => {
    renderList()

    const first = await screen.findByRole('link', { name: 'Buy 1.5 NOVA' })
    expect(first).toHaveAttribute('href', `/ops/orders/${summary(1).id}`)
    expect(screen.getByRole('tab', { name: 'Stuck' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    expect(asked()).toEqual(['?view=stuck'])
  })

  it('says of each order whose it is, where it stands, why, and what has moved', async () => {
    pages['?view=stuck'] = {
      orders: [
        summary(1),
        {
          ...summary(2, 'held_back'),
          state: 'partially_filled',
          filledAmount: '1250.5',
          customerName: null,
        },
        summary(3, null),
      ],
      nextCursor: null,
    }
    renderList()
    await screen.findByRole('link', { name: 'Buy 1.5 NOVA' })
    const [headings, ...orders] = rowsOf(screen.getByRole('table'))
    expect(headings).toEqual([
      'Order',
      'Customer',
      'State',
      'Why',
      'Filled for',
      'Placed',
    ])
    expect(orders.map((row) => row.slice(0, 5))).toEqual([
      [
        'Buy 1.5 NOVA',
        'Jordan Lee',
        'At the brokerPast its time',
        'Past its time',
        // Not $0.00: nothing has moved
        '',
      ],
      [
        'Buy 2.5 NOVA',
        'c0ffee…0001',
        'Partly filledBehind a dead event',
        'Behind a dead event',
        '$1,250.50',
      ],
      ['Buy 3.5 NOVA', 'Jordan Lee', 'At the broker', '', ''],
    ])
  })

  it('leads from a customer to all of their orders', async () => {
    renderList()
    const [customer] = await screen.findAllByRole('link', {
      name: 'Jordan Lee',
    })
    expect(customer).toHaveAttribute(
      'href',
      `/ops/orders?view=all&id=${CUSTOMER}`
    )
  })

  it('keeps the view in the URL, and Back returns to the one before', async () => {
    renderList()
    await screen.findByRole('link', { name: 'Buy 1.5 NOVA' })

    await userEvent.click(screen.getByRole('tab', { name: 'All' }))

    expect(fakeBrowser.search).toBe('view=all')
    expect(
      await screen.findByRole('link', { name: 'Buy 4.5 NOVA' })
    ).toBeVisible()

    fakeBrowser.back()
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Stuck' })).toHaveAttribute(
        'aria-selected',
        'true'
      )
    )
  })
})

describe('OrdersList: the filters', () => {
  it('reads the filters of the URL and sends them', async () => {
    fakeBrowser.reset(
      '/ops/orders',
      `view=all&state=submitted&side=buy&symbol=NOVA&id=${CUSTOMER}`
    )
    renderList()

    expect(await screen.findByText('No orders match')).toBeVisible()
    expect(asked()).toEqual([
      `?view=all&state=submitted&side=buy&symbol=NOVA&search=${CUSTOMER}`,
    ])
    expect(
      screen.getByRole('textbox', { name: 'Order or customer id' })
    ).toHaveValue(CUSTOMER)
  })

  it('writes a filter to the URL, and keeps the view when they are cleared', async () => {
    fakeBrowser.reset('/ops/orders', 'view=all')
    renderList()
    await screen.findByRole('table')

    await userEvent.click(screen.getByRole('combobox', { name: 'Side' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Sells' }))
    expect(fakeBrowser.search).toBe('view=all&side=sell')

    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(fakeBrowser.search).toBe('view=all')
  })

  it('looks up an id, of an order or of a customer', async () => {
    renderList()
    await screen.findByRole('table')

    await userEvent.type(
      screen.getByRole('textbox', { name: 'Order or customer id' }),
      `${summary(2).id.toUpperCase()}{Enter}`
    )

    expect(fakeBrowser.search).toBe(`id=${summary(2).id}`)
    await waitFor(() =>
      expect(asked().at(-1)).toBe(`?view=stuck&search=${summary(2).id}`)
    )
  })

  it('refuses text that is not an id, and sends nothing', async () => {
    renderList()
    await screen.findByRole('table')

    await userEvent.type(
      screen.getByRole('textbox', { name: 'Order or customer id' }),
      'order 12{Enter}'
    )

    expect(
      screen.getByText('That is not an id. Paste it in full.')
    ).toBeVisible()
    expect(fakeBrowser.search).toBe('')
  })
})

describe('OrdersList: empty, failed and paged', () => {
  it('says nothing is stuck, and that nothing matches once filtered', async () => {
    pages['?view=stuck'] = { orders: [], nextCursor: null }
    renderList()
    expect(await screen.findByText('Nothing is stuck')).toBeVisible()

    fakeBrowser.reset('/ops/orders', 'symbol=ACME')
    expect(await screen.findByText('No orders match')).toBeVisible()
  })

  it('shows a load that failed, with a way to try again', async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            type: 'about:blank',
            title: 'Internal Server Error',
            status: 500,
            code: 'INTERNAL_ERROR',
          }),
          {
            status: 500,
            headers: { 'content-type': 'application/problem+json' },
          }
        )
    )
    renderList()

    expect(await screen.findByText('The orders did not load')).toBeVisible()
    expect(screen.getByRole('button', { name: /Try again/ })).toBeVisible()
  })

  it('keeps the page on screen while the next one loads, then moves focus to it', async () => {
    let answer: (response: Response) => void = () => {}
    const base = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation((input, init) =>
      new URL((input as Request).url).search.includes('cursor=page-2')
        ? new Promise<Response>((resolve) => {
            answer = resolve
          })
        : base(input, init)
    )
    renderList()
    await screen.findByRole('link', { name: 'Buy 1.5 NOVA' })

    await userEvent.click(screen.getByRole('button', { name: /Next/ }))

    // The first page stays while the second is on its way
    expect(fakeBrowser.search).toBe('cursor=page-2')
    expect(screen.getByRole('link', { name: 'Buy 1.5 NOVA' })).toBeVisible()
    expect(screen.queryByText('Nothing is stuck')).toBeNull()

    answer(
      new Response(JSON.stringify(pages['?view=stuck&cursor=page-2']), {
        headers: { 'content-type': 'application/json' },
      })
    )
    const row = await screen.findByRole('link', { name: 'Buy 3.5 NOVA' })
    await waitFor(() =>
      expect(document.activeElement).toBe(row.closest('[role=table]'))
    )
  })

  it('moves to the next page with the cursor in the URL, and back to the first', async () => {
    renderList()
    await screen.findByRole('link', { name: 'Buy 1.5 NOVA' })

    const pager = screen.getByRole('navigation', { name: 'Pages of orders' })
    await userEvent.click(within(pager).getByRole('button', { name: /Next/ }))

    expect(fakeBrowser.search).toBe('cursor=page-2')
    expect(
      await screen.findByRole('link', { name: 'Buy 3.5 NOVA' })
    ).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /First page/ }))
    expect(fakeBrowser.search).toBe('')
  })
})
