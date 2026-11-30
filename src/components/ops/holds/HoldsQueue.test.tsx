import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { HoldsQueue } from './HoldsQueue'
import type { HoldState, HoldSummary } from './holds-query'

const summary = (n: number, state: HoldState = 'open'): HoldSummary => ({
  id: `0b9f8a52-4c11-4f7e-9d0a-${String(n).padStart(12, '0')}`,
  state,
  reason: 'SCREENING_PROVIDER_REVIEW',
  reasonLabel: 'Provider asked for a review',
  subject: {
    type: 'transfer',
    id: `b5d7c1e2-0000-4000-8000-${String(n).padStart(12, '0')}`,
  },
  customerId: 'c0ffee00-0000-4000-8000-000000000001',
  direction: 'out',
  asset: 'USD',
  amount: `${100 + n}.66`,
  counterparty: null,
  openedAt: '2026-03-02T09:00:00.000Z',
  decidedAt: state === 'open' ? null : '2026-03-02T10:00:00.000Z',
  version: state === 'open' ? 1 : 2,
})

/** Two pages of open holds, and one of decided ones. */
const PAGES: Record<
  string,
  { holds: HoldSummary[]; nextCursor: string | null }
> = {
  'open:': { holds: [summary(1), summary(2)], nextCursor: 'page-2' },
  'open:page-2': { holds: [summary(3)], nextCursor: null },
  'decided:': {
    holds: [summary(4, 'released'), summary(5, 'rejected')],
    nextCursor: null,
  },
}

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) => {
    const url = new URL((input as Request).url)
    const page =
      PAGES[
        `${url.searchParams.get('state')}:${url.searchParams.get('cursor') ?? ''}`
      ]
    return new Response(JSON.stringify(page), {
      headers: { 'content-type': 'application/json' },
    })
  })
})

function renderQueue() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <HoldsQueue />
    </QueryClientProvider>
  )
}

describe('HoldsQueue: the tabs', () => {
  it('renders a panel for every tab, with the list inside the open one', async () => {
    renderQueue()
    await screen.findByRole('table')

    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Open', 'Decided'])
    for (const tab of tabs) {
      // Each tab names a panel that is there to name
      const panel = document.getElementById(tab.getAttribute('aria-controls')!)
      expect(panel, tab.textContent!).not.toBeNull()
      expect(panel).toHaveAttribute('role', 'tabpanel')
    }
    const open = screen.getByRole('tabpanel', { name: 'Open' })
    expect(within(open).getByRole('table')).toHaveTextContent(/101\.66/)
  })

  it('shows the decided holds inside the panel of their tab', async () => {
    renderQueue()
    await screen.findByRole('table')

    await userEvent.click(screen.getByRole('tab', { name: 'Decided' }))

    const decided = await screen.findByRole('tabpanel', { name: 'Decided' })
    expect(
      await within(decided).findByRole('link', { name: /104\.66/ })
    ).toBeVisible()
    expect(within(decided).getByRole('table')).toHaveTextContent(/105\.66/)
  })
})

describe('HoldsQueue: Show more', () => {
  it('moves focus to the first new row when the last page takes the button away', async () => {
    renderQueue()

    await userEvent.click(
      await screen.findByRole('button', { name: 'Show more' })
    )

    const first = await screen.findByRole('link', { name: /103\.66/ })
    await waitFor(() => expect(first).toHaveFocus())
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })
})

describe('HoldsQueue: a load that fails', () => {
  it('keeps the loaded holds on screen when loading them again fails', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    render(
      <QueryClientProvider client={client}>
        <HoldsQueue />
      </QueryClientProvider>
    )
    await screen.findByRole('link', { name: /101\.66/ })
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
