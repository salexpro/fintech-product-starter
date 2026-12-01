import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { POLL_FAST_MS } from '~lib/api/polling'

import {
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
