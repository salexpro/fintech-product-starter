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

import { fakeBrowser } from '~test/support/fake-navigation'

import type { OpsTransferSummary } from './transfers-query'
import { listQueryOf, TransfersList } from './TransfersList'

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
  patch: Partial<OpsTransferSummary> = {}
): OpsTransferSummary => ({
  id: `0b9f8a52-4c11-4f7e-9d0a-${String(n).padStart(12, '0')}`,
  kind: 'withdrawal',
  rail: 'bank',
  state: 'parked',
  parkedFrom: 'submitting',
  reason: 'PROVIDER_RETRIES_EXHAUSTED',
  reasonLabel: 'The provider stayed down',
  customerId: CUSTOMER,
  asset: 'USD',
  amount: `${40 + n}.17`,
  providerReference: null,
  createdAt: '2026-03-02T09:00:00.000Z',
  parkedAt: '2026-03-02T10:00:00.000Z',
  version: 3,
  ...patch,
})

/** The requests the screen sent for the list, as their query strings. */
const asked = () =>
  fetchMock.mock.calls.map(([input]) => {
    const url = new URL((input as Request).url)
    return url.search.replace(/^\?/, '')
  })

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

/** What the server answers, by the query string of the request. */
let pages: Record<
  string,
  { transfers: OpsTransferSummary[]; nextCursor: string | null }
>

beforeEach(() => {
  fakeBrowser.reset('/ops/transfers')
  pages = {
    'state=parked': {
      transfers: [summary(1), summary(2)],
      nextCursor: 'page-2',
    },
    'state=parked&cursor=page-2': { transfers: [summary(3)], nextCursor: null },
    '': {
      transfers: [
        summary(4, {
          kind: 'deposit',
          state: 'settled',
          parkedFrom: null,
          reason: null,
          reasonLabel: null,
          parkedAt: null,
          providerReference: 'mock_rails_4',
        }),
      ],
      nextCursor: null,
    },
  }
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) => {
    const search = new URL((input as Request).url).search.replace(/^\?/, '')
    const page = pages[search] ?? { transfers: [], nextCursor: null }
    return json(page)
  })
})

afterEach(() => fakeBrowser.restore())

function renderList() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <TransfersList />
    </QueryClientProvider>
  )
}

describe('TransfersList: the parked view', () => {
  it('is the default: it asks for parked transfers and links each to its page', async () => {
    renderList()

    const panel = await screen.findByRole('tabpanel', { name: 'Parked' })
    const link = await within(panel).findByRole('link', { name: /41\.17/ })
    expect(link).toHaveAttribute('href', `/ops/transfers/${summary(1).id}`)
    expect(within(panel).getByRole('table')).toHaveTextContent(
      'The provider stayed down'
    )
    expect(asked()).toEqual(['state=parked'])
    expect(fakeBrowser.search).toBe('')
    // The state is the view here, so there is no state to choose
    expect(within(panel).queryByRole('combobox', { name: 'State' })).toBeNull()
  })

  it('pages with the cursor in the URL, and Back returns to the first page', async () => {
    renderList()
    await screen.findByRole('link', { name: /41\.17/ })

    await userEvent.click(screen.getByRole('button', { name: /Next/ }))

    expect(fakeBrowser.search).toBe('cursor=page-2')
    expect(await screen.findByRole('link', { name: /43\.17/ })).toBeVisible()
    expect(asked()).toContain('state=parked&cursor=page-2')

    act(() => fakeBrowser.back())
    expect(await screen.findByRole('link', { name: /41\.17/ })).toBeVisible()
  })

  it('says no parked transfer matches a search, and points to the full list', async () => {
    fakeBrowser.reset('/ops/transfers', 'search=mock_rails_9')
    renderList()

    expect(await screen.findByText('No parked transfer matches')).toBeVisible()
    expect(screen.queryByText('Nothing is parked')).toBeNull()
    await userEvent.click(
      screen.getByRole('button', { name: 'Look in all transfers' })
    )
    expect(fakeBrowser.search).toBe('search=mock_rails_9&view=all')
  })

  it('says when nothing is parked', async () => {
    pages['state=parked'] = { transfers: [], nextCursor: null }
    renderList()
    expect(await screen.findByText('Nothing is parked')).toBeVisible()
  })

  it('says when the list did not load, and loads it again on request', async () => {
    fetchMock.mockImplementationOnce(async () =>
      json(
        {
          type: 'about:blank',
          title: 'Internal Server Error',
          status: 500,
          code: 'INTERNAL_ERROR',
          detail: 'Something went wrong on our side.',
        },
        500
      )
    )
    renderList()

    expect(await screen.findByText('The transfers did not load')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: /Try again/ }))
    expect(await screen.findByRole('link', { name: /41\.17/ })).toBeVisible()
  })
})

describe('TransfersList: the full list and its filters', () => {
  it('keeps the view, the state, the kind and the search in the URL', async () => {
    renderList()
    await screen.findByRole('link', { name: /41\.17/ })

    await userEvent.click(screen.getByRole('tab', { name: 'All' }))
    expect(fakeBrowser.search).toBe('view=all')
    const panel = await screen.findByRole('tabpanel', { name: 'All' })
    expect(
      await within(panel).findByRole('link', { name: /44\.17/ })
    ).toBeVisible()
    expect(asked()).toContain('')

    await userEvent.click(
      within(panel).getByRole('combobox', { name: 'State' })
    )
    await userEvent.click(await screen.findByRole('option', { name: 'Failed' }))
    expect(fakeBrowser.search).toBe('view=all&state=failed')
    await waitFor(() => expect(asked()).toContain('state=failed'))

    await userEvent.click(within(panel).getByRole('combobox', { name: 'Kind' }))
    await userEvent.click(
      await screen.findByRole('option', { name: 'Deposits' })
    )
    expect(fakeBrowser.search).toBe('view=all&state=failed&kind=deposit')

    await userEvent.type(
      within(panel).getByRole('textbox', { name: 'Transfer or reference' }),
      'mock_rails_4{Enter}'
    )
    expect(fakeBrowser.search).toBe(
      'view=all&state=failed&kind=deposit&search=mock_rails_4'
    )
    await waitFor(() =>
      expect(asked()).toContain('state=failed&kind=deposit&search=mock_rails_4')
    )
    expect(await screen.findByText('No transfers match')).toBeVisible()

    // Clear filters keeps the view
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(fakeBrowser.search).toBe('view=all')

    // Back steps through what was chosen
    act(() => fakeBrowser.back())
    expect(fakeBrowser.search).toBe(
      'view=all&state=failed&kind=deposit&search=mock_rails_4'
    )
  })

  it('names the order of the full list by the state chosen', async () => {
    fakeBrowser.reset('/ops/transfers', 'view=all&state=parked')
    pages['state=parked'] = { transfers: [summary(1)], nextCursor: null }
    renderList()
    expect(
      await screen.findByRole('table', {
        name: 'Parked transfers, the one that has waited longest first',
      })
    ).toBeVisible()

    act(() => fakeBrowser.push('/ops/transfers?view=all'))
    expect(
      await screen.findByRole('table', { name: 'Transfers, the newest first' })
    ).toBeVisible()
  })

  it('narrows to one customer from a link, and widens again', async () => {
    fakeBrowser.reset('/ops/transfers', `view=all&customer=${CUSTOMER}`)
    pages[`customerId=${CUSTOMER}`] = pages['']
    renderList()

    expect(await screen.findByRole('link', { name: /44\.17/ })).toBeVisible()
    expect(asked()).toEqual([`customerId=${CUSTOMER}`])
    expect(
      screen.getByText(/Only the transfers of customer/)
    ).toHaveTextContent('c0ffee00')

    await userEvent.click(
      screen.getByRole('button', {
        name: 'Show the transfers of every customer',
      })
    )
    expect(fakeBrowser.search).toBe('view=all')
  })

  it('reads a bad value in the URL as the default, and never breaks', async () => {
    fakeBrowser.reset('/ops/transfers', 'view=sideways&kind=refund&customer=x')
    renderList()
    expect(await screen.findByRole('link', { name: /41\.17/ })).toBeVisible()
    expect(asked()).toEqual(['state=parked'])
  })
})

describe('TransfersList: the stuck view', () => {
  it('opens from a link, and says when nothing is in it', async () => {
    fakeBrowser.reset('/ops/transfers', 'view=stuck')
    pages['view=stuck'] = { transfers: [], nextCursor: null }
    renderList()
    const panel = await screen.findByRole('tabpanel', { name: 'Stuck' })
    expect(await within(panel).findByText('Nothing is stuck')).toBeVisible()
    expect(asked()).toEqual(['view=stuck'])
    expect(within(panel).queryByRole('combobox', { name: 'State' })).toBeNull()
  })
})

describe('listQueryOf', () => {
  const values = {
    kind: 'any',
    state: 'failed',
    customer: '',
    search: '',
  } as const

  it('asks the parked view for parked transfers, whatever state was chosen', () => {
    expect(listQueryOf('parked', values, null)).toEqual({ state: 'parked' })
  })

  it('asks the stuck view for those that wait for a person, in any state', () => {
    expect(listQueryOf('stuck', values, null)).toEqual({ view: 'stuck' })
  })

  it('leaves out every filter that is at its default', () => {
    expect(listQueryOf('all', { ...values, state: 'any' }, 'page-2')).toEqual({
      cursor: 'page-2',
    })
    expect(
      listQueryOf(
        'all',
        { kind: 'deposit', state: 'settled', customer: CUSTOMER, search: 'r1' },
        null
      )
    ).toEqual({
      state: 'settled',
      kind: 'deposit',
      customerId: CUSTOMER,
      search: 'r1',
    })
  })
})
