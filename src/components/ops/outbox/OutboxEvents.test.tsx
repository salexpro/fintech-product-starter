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

import { OutboxEvents } from './OutboxEvents'
import type { OutboxEventSummary, OutboxSummary } from './outbox-query'

vi.mock('next/navigation', async () =>
  (await import('~test/support/fake-navigation')).navigationModule()
)

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

const event = (
  n: number,
  status: OutboxEventSummary['status'] = 'pending'
): OutboxEventSummary => ({
  eventId: `6f1c2a52-4c11-4f7e-9d0a-${String(n).padStart(12, '0')}`,
  type: 'transfer.created',
  aggregate: {
    type: 'transfer',
    id: `b5d7c1e2-0000-4000-8000-${String(n).padStart(12, '0')}`,
    opsPath: null,
  },
  status,
  attempts: status === 'dead' ? 33 : 2,
  maxAttempts: 33,
  nextAttemptAt: '2026-03-02T09:00:00.000Z',
  createdAt: '2026-03-02T08:00:00.000Z',
  processedAt: null,
})

const summary: OutboxSummary = {
  counts: { pending: 1, processing: 0, done: 0, dead: 1 },
  byType: [],
  oldestPending: null,
  handlerTypes: ['order.created', 'transfer.created'],
  switches: [],
}

/** The pages the server has, by query string. */
let pages: Record<string, unknown> = {}
const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fakeBrowser.reset('/ops/outbox')
  pages = {
    '': { events: [event(1, 'dead'), event(2)], nextCursor: 'page-2' },
    'cursor=page-2': { events: [event(3)], nextCursor: null },
    'status=dead': { events: [event(1, 'dead')], nextCursor: null },
    'type=order.created': { events: [], nextCursor: null },
  }
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) => {
    const url = new URL((input as Request).url)
    if (url.pathname === '/api/ops/v1/outbox/summary') {
      return new Response(JSON.stringify(summary), {
        headers: { 'content-type': 'application/json' },
      })
    }
    const page = pages[url.searchParams.toString()]
    if (!page) {
      return new Response(
        JSON.stringify({
          type: 'about:blank',
          title: 'Server error',
          status: 500,
          code: 'INTERNAL_ERROR',
          detail: 'Something went wrong on the server.',
        }),
        { status: 500, headers: { 'content-type': 'application/problem+json' } }
      )
    }
    return new Response(JSON.stringify(page), {
      headers: { 'content-type': 'application/json' },
    })
  })
})
afterEach(() => fakeBrowser.restore())

function renderList() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <OutboxEvents />
    </QueryClientProvider>
  )
}

const rowLinks = () =>
  within(screen.getByRole('table')).getAllByRole('link') as HTMLAnchorElement[]

describe('OutboxEvents: the list', () => {
  it('shows each event with its status and attempts, linking to its page', async () => {
    renderList()
    await screen.findByText('33 of 33')
    expect(rowLinks()[0]).toHaveAttribute(
      'href',
      `/ops/outbox/${event(1).eventId}`
    )
    expect(screen.getByText('33 of 33')).toBeVisible()
    // What it is about in words, with the code that logs and code have
    expect(rowLinks()[0]).toHaveTextContent('Transfer created')
    expect(rowLinks()[0]).toHaveTextContent('transfer.created')
  })

  it('moves to the next page through the cursor in the URL', async () => {
    renderList()
    await userEvent.click(await screen.findByRole('button', { name: /Next/ }))
    expect(fakeBrowser.search).toBe('cursor=page-2')
    await waitFor(() => expect(rowLinks()).toHaveLength(1))
    expect(rowLinks()[0]).toHaveAttribute(
      'href',
      `/ops/outbox/${event(3).eventId}`
    )
  })
})

describe('OutboxEvents: the filters', () => {
  it('keeps the status in the URL and asks the server for it', async () => {
    renderList()
    await screen.findByText('33 of 33')

    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Dead' }))

    expect(fakeBrowser.search).toBe('status=dead')
    const last = fetchMock.mock.calls.at(-1)![0] as Request
    expect(new URL(last.url).searchParams.get('status')).toBe('dead')
  })

  it('offers the types this version handles in words, and asks for the code', async () => {
    renderList()
    // The types come with the summary
    await screen.findByText('33 of 33')
    await userEvent.click(screen.getByRole('combobox', { name: 'Type' }))
    await screen.findByRole('option', { name: 'Order placed' })
    expect(
      screen.getAllByRole('option').map((option) => option.textContent)
    ).toEqual(['Any type', 'Order placed', 'Transfer created'])
    await userEvent.click(screen.getByRole('option', { name: 'Order placed' }))
    expect(fakeBrowser.search).toBe('type=order.created')
  })

  it('reads a filter from a link, and says when nothing matches it', async () => {
    fakeBrowser.reset('/ops/outbox', 'type=order.created')
    renderList()
    expect(
      await screen.findByText('No event matches these filters')
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeVisible()
  })

  it('says nothing is waiting when the default list is empty', async () => {
    pages[''] = { events: [], nextCursor: null }
    renderList()
    expect(await screen.findByText('Nothing is waiting')).toBeVisible()
  })

  it('shows an error with a retry when the list does not load', async () => {
    fakeBrowser.reset('/ops/outbox', 'status=processing')
    renderList()
    expect(await screen.findByText('The events did not load')).toBeVisible()
    pages['status=processing'] = { events: [event(4)], nextCursor: null }
    await userEvent.click(screen.getByRole('button', { name: /Try again/ }))
    expect(await screen.findByText('2 of 33')).toBeVisible()
  })

  it('follows Back to the filters before', async () => {
    renderList()
    await screen.findByText('33 of 33')
    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Dead' }))
    expect(fakeBrowser.search).toBe('status=dead')

    act(() => fakeBrowser.back())
    expect(fakeBrowser.search).toBe('')
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveTextContent(
      'Not done'
    )
  })
})
