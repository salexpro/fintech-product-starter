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
import { rowsOf } from '~test/support/table-rows'

import { HoldsQueue } from './HoldsQueue'
import type { HoldState, HoldSummary } from './holds-query'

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
  state: HoldState = 'open',
  reason = 'SCREENING_PROVIDER_REVIEW'
): HoldSummary => ({
  id: `0b9f8a52-4c11-4f7e-9d0a-${String(n).padStart(12, '0')}`,
  state,
  reason,
  reasonLabel:
    reason === 'SCREENING_AMOUNT_LIMIT'
      ? 'Over the review limit'
      : 'Provider asked for a review',
  subject: {
    type: 'transfer',
    id: `b5d7c1e2-0000-4000-8000-${String(n).padStart(12, '0')}`,
  },
  customerId: CUSTOMER,
  customerName: 'Jordan Lee',
  direction: 'out',
  asset: 'USD',
  amount: `${100 + n}.66`,
  counterparty: null,
  openedAt: '2026-03-02T09:00:00.000Z',
  decidedAt: state === 'open' ? null : '2026-03-02T10:00:00.000Z',
  version: state === 'open' ? 1 : 2,
})

/** Pages by state, reason and cursor, as the server would answer. */
const PAGES: Record<
  string,
  { holds: HoldSummary[]; nextCursor: string | null }
> = {
  'open::': { holds: [summary(1), summary(2)], nextCursor: 'page-2' },
  'open::page-2': { holds: [summary(3)], nextCursor: null },
  'open:SCREENING_AMOUNT_LIMIT:': {
    holds: [summary(6, 'open', 'SCREENING_AMOUNT_LIMIT')],
    nextCursor: null,
  },
  'decided::': {
    holds: [summary(4, 'released'), summary(5, 'rejected')],
    nextCursor: null,
  },
  'released:SCREENING_CHECK_FAILED:': { holds: [], nextCursor: null },
}

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

/** The query of every request the list sent, as `state:reason:cursor`. */
const asked = () =>
  fetchMock.mock.calls.map(([input]) => {
    const url = new URL((input as Request).url)
    return ['state', 'reason', 'cursor']
      .map((name) => url.searchParams.get(name) ?? '')
      .join(':')
  })

beforeEach(() => {
  fakeBrowser.reset('/ops/holds')
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) => {
    const url = new URL((input as Request).url)
    const key = ['state', 'reason', 'cursor']
      .map((name) => url.searchParams.get(name) ?? '')
      .join(':')
    const page = PAGES[key]
    return page
      ? json(page)
      : json(
          {
            type: 'about:blank',
            title: 'Unprocessable Content',
            status: 422,
            code: 'VALIDATION_FAILED',
            detail: 'The request is not valid.',
          },
          422
        )
  })
})

afterEach(() => {
  fakeBrowser.restore()
  vi.useRealTimers()
})

function renderQueue() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rendered = render(
    <QueryClientProvider client={client}>
      <HoldsQueue />
    </QueryClientProvider>
  )
  return { ...rendered, client }
}

async function choose(label: string, option: string) {
  await userEvent.click(screen.getByRole('combobox', { name: label }))
  await userEvent.click(await screen.findByRole('option', { name: option }))
}

describe('HoldsQueue: what a row says', () => {
  beforeEach(() =>
    vi.useFakeTimers({
      now: new Date('2026-03-02T12:30:00.000Z'),
      toFake: ['Date'],
    })
  )

  it('says of an open one whose it is, why and for how long, and not that it is open', async () => {
    renderQueue()
    await screen.findByRole('link', { name: /101\.66/ })
    expect(rowsOf(screen.getByRole('table')).slice(0, 2)).toEqual([
      ['Amount', 'Direction', 'Customer', 'Why', 'Waiting'],
      [
        '$101.66',
        'Going out',
        'Jordan Lee',
        'Provider asked for a review',
        '3 hours',
      ],
    ])
    const [customer] = screen.getAllByRole('link', { name: 'Jordan Lee' })
    expect(customer).toHaveAttribute('href', `/ops/customers/${CUSTOMER}`)
  })

  it('says of a decided one how it ended and when', async () => {
    fakeBrowser.reset('/ops/holds', 'state=decided')
    renderQueue()
    await screen.findByRole('link', { name: /104\.66/ })
    const [headings, ...rows] = rowsOf(screen.getByRole('table'))
    expect(headings).toEqual([
      'Amount',
      'Direction',
      'Customer',
      'Why',
      'State',
      'Decided',
    ])
    expect(rows.map((row) => row[4])).toEqual(['Released', 'Rejected'])
    // In the time zone of the reader, without the year every row would repeat
    expect(rows[0][5]).toMatch(/^Mar \d, \d+:00 [AP]M$/)
  })
})

describe('HoldsQueue: the filters in the URL', () => {
  it('shows the open holds, the longest waiting first, on the plain path', async () => {
    renderQueue()
    expect(await screen.findByRole('link', { name: /101\.66/ })).toBeVisible()
    expect(screen.getByRole('table')).toHaveAccessibleName(
      'Open holds, the one that has waited longest first'
    )
    expect(asked()).toEqual(['open::'])
    expect(fakeBrowser.search).toBe('')
  })

  it('narrows to a reason, keeps it in the query string, and goes back with Back', async () => {
    renderQueue()
    await screen.findByRole('link', { name: /101\.66/ })

    await choose('Reason', 'Over the review limit')

    expect(await screen.findByRole('link', { name: /106\.66/ })).toBeVisible()
    expect(screen.queryByRole('link', { name: /101\.66/ })).toBeNull()
    expect(fakeBrowser.search).toBe('reason=SCREENING_AMOUNT_LIMIT')

    act(() => fakeBrowser.back())
    expect(await screen.findByRole('link', { name: /101\.66/ })).toBeVisible()
    expect(fakeBrowser.search).toBe('')
  })

  it('reads the filters from a link, and shows the decided holds by their decision', async () => {
    fakeBrowser.reset('/ops/holds', 'state=decided')
    renderQueue()
    const table = await screen.findByRole('table', {
      name: 'Decided holds, the latest decision first',
    })
    expect(within(table).getByRole('link', { name: /104\.66/ })).toBeVisible()
    expect(table).toHaveTextContent('Decided')
    expect(asked()).toEqual(['decided::'])
  })

  it('reads a value it does not know as the default', async () => {
    fakeBrowser.reset('/ops/holds', 'state=held&reason=NOT_A_REASON')
    renderQueue()
    expect(await screen.findByRole('link', { name: /101\.66/ })).toBeVisible()
    expect(asked()).toEqual(['open::'])
  })
})

describe('HoldsQueue: the pager', () => {
  it('moves to the next page with its cursor in the URL, and back to the first', async () => {
    renderQueue()
    await screen.findByRole('link', { name: /101\.66/ })

    await userEvent.click(screen.getByRole('button', { name: /Next/ }))

    expect(await screen.findByRole('link', { name: /103\.66/ })).toBeVisible()
    expect(fakeBrowser.search).toBe('cursor=page-2')
    expect(screen.queryByRole('button', { name: /Next/ })).toBeNull()
    await waitFor(() => expect(screen.getByRole('table')).toHaveFocus())

    await userEvent.click(screen.getByRole('button', { name: /First page/ }))
    expect(await screen.findByRole('link', { name: /101\.66/ })).toBeVisible()
    expect(fakeBrowser.search).toBe('')
  })

  it('keeps the page before on screen while the next one loads, and gives focus to the new one', async () => {
    renderQueue()
    await screen.findByRole('link', { name: /101\.66/ })
    let answer: (response: Response) => void = () => {}
    fetchMock.mockImplementationOnce(
      () => new Promise<Response>((resolve) => (answer = resolve))
    )

    await userEvent.click(screen.getByRole('button', { name: /Next/ }))

    // Asked for, and not here yet: the rows before stay, without focus
    expect(fakeBrowser.search).toBe('cursor=page-2')
    expect(screen.getByRole('link', { name: /101\.66/ })).toBeVisible()
    expect(screen.getByRole('table')).not.toHaveFocus()

    await act(async () => answer(json(PAGES['open::page-2'])))
    expect(await screen.findByRole('link', { name: /103\.66/ })).toBeVisible()
    await waitFor(() => expect(screen.getByRole('table')).toHaveFocus())
  })

  it('drops the cursor when a filter changes', async () => {
    fakeBrowser.reset('/ops/holds', 'cursor=page-2')
    renderQueue()
    await screen.findByRole('link', { name: /103\.66/ })

    await choose('Reason', 'Over the review limit')

    expect(fakeBrowser.search).toBe('reason=SCREENING_AMOUNT_LIMIT')
  })
})

describe('HoldsQueue: nothing to show', () => {
  it('says no hold matches, and offers to clear the filters', async () => {
    fakeBrowser.reset(
      '/ops/holds',
      'state=released&reason=SCREENING_CHECK_FAILED'
    )
    renderQueue()

    expect(
      await screen.findByText('No hold matches these filters')
    ).toBeVisible()
    const clear = screen.getAllByRole('button', { name: 'Clear filters' })
    await userEvent.click(clear.at(-1)!)

    expect(await screen.findByRole('link', { name: /101\.66/ })).toBeVisible()
    expect(fakeBrowser.search).toBe('')
  })

  it('says the list did not load, with the reason, and tries again', async () => {
    fakeBrowser.reset('/ops/holds', 'cursor=not-a-cursor')
    renderQueue()

    expect(await screen.findByText('The holds did not load')).toBeVisible()
    expect(screen.getByText('The request is not valid.')).toBeVisible()
    // An old cursor: the way back to the first page is still there
    await userEvent.click(screen.getByRole('button', { name: /First page/ }))
    expect(await screen.findByRole('link', { name: /101\.66/ })).toBeVisible()
  })

  it('keeps the loaded holds on screen when loading them again fails', async () => {
    const { client } = renderQueue()
    await screen.findByRole('link', { name: /101\.66/ })
    fetchMock.mockImplementation(async () =>
      json(
        {
          type: 'about:blank',
          title: 'Internal Server Error',
          status: 500,
          code: 'INTERNAL_ERROR',
        },
        500
      )
    )

    await act(() => client.refetchQueries())

    expect(
      await screen.findByText(
        'The holds could not be loaded again. These are the ones loaded before.'
      )
    ).toBeVisible()
    expect(screen.getByRole('link', { name: /101\.66/ })).toBeVisible()
    expect(screen.queryByText('The holds did not load')).toBeNull()
  })
})
