import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { POLL_FAST_MS } from '~lib/api/polling'

import {
  address,
  json,
  problem,
  renderWith,
  seededClient,
  transfer,
} from './test-helpers'
import { TransferList } from './TransferList'

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

const NOW = new Date('2026-03-01T10:00:10.000Z')

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(NOW)
})

afterEach(() => vi.useRealTimers())

const id = (n: number) =>
  `0b6d4e55-9c1f-4a3d-8b7e-${String(n).padStart(12, '0')}`

/** The first page holds one deposit under way, the second an old one. */
function answerPages() {
  fetchMock.mockImplementation(async (input) => {
    const url = new URL((input as Request).url)
    if (url.searchParams.get('cursor')) {
      return json({
        transfers: [
          transfer({
            id: id(2),
            state: 'processing',
            createdAt: '2026-02-01T10:00:00.000Z',
          }),
        ],
        nextCursor: null,
      })
    }
    return json({
      transfers: [transfer({ id: id(1), createdAt: NOW.toISOString() })],
      nextCursor: 'page-two',
    })
  })
}

const listCalls = () =>
  fetchMock.mock.calls.map(([input]) => new URL((input as Request).url))

describe('TransferList', () => {
  it('tells in from out by the word and the sign, and says which account or address', async () => {
    fetchMock.mockImplementation(async () =>
      json({
        transfers: [
          transfer({ id: id(1), state: 'completed', final: true }),
          transfer({
            id: id(2),
            kind: 'withdrawal',
            rail: 'chain',
            state: 'completed',
            final: true,
            asset: {
              code: 'ACUSD',
              name: 'Acme USD',
              kind: 'stablecoin',
              scale: 6,
            },
            amount: '25.500000',
            fundingSource: null,
            destination: { id: id(9), label: 'My wallet', address },
          }),
          transfer({ id: id(3), state: 'returned', final: true }),
        ],
        nextCursor: null,
      })
    )
    renderWith(<TransferList />, seededClient())
    // Newest first, and the highest id first within a moment
    const [returned, send, deposit] = await screen.findAllByRole('link')
    expect(deposit).toHaveTextContent('Deposit')
    expect(deposit).toHaveTextContent('Everyday checking, ending 4821')
    expect(deposit).toHaveTextContent('+$25.00')
    expect(send).toHaveTextContent('Withdrawal')
    expect(send).toHaveTextContent('My wallet, 0x5e5e…5e5e')
    expect(send).toHaveTextContent('−25.50 ACUSD')
    // It did not happen, so its amount does not count
    expect(returned).toHaveTextContent('Returned')
    expect(within(returned).getByText('+$25.00')).toHaveClass('line-through')
    expect(within(deposit).getByText('+$25.00')).not.toHaveClass('line-through')
  })

  it('asks again for its first page only, however many pages are loaded', async () => {
    answerPages()
    renderWith(<TransferList />, seededClient())
    await userEvent.click(
      await screen.findByRole('button', { name: 'Show more' })
    )
    await waitFor(() => expect(listCalls()).toHaveLength(2))

    await act(() => vi.advanceTimersByTimeAsync(POLL_FAST_MS * 3 + 100))

    const later = listCalls().slice(2)
    expect(later.length).toBeGreaterThan(0)
    for (const url of later) expect(url.searchParams.get('cursor')).toBeNull()
    // Both pages are still listed
    expect(screen.getAllByRole('link')).toHaveLength(2)
  })

  it('keeps the list on screen when a check fails', async () => {
    answerPages()
    renderWith(<TransferList />, seededClient())
    await screen.findByRole('button', { name: 'Show more' })
    fetchMock.mockImplementation(async () =>
      problem(503, 'SERVICE_UNAVAILABLE')
    )

    await act(() => vi.advanceTimersByTimeAsync(POLL_FAST_MS + 100))

    expect(
      await screen.findByText(/could not check for news just now/)
    ).toBeInTheDocument()
    expect(screen.getAllByRole('link').length).toBeGreaterThan(0)
    expect(
      screen.queryByText('Your transfers did not load')
    ).not.toBeInTheDocument()
  })
})
