import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { json } from '~components/transfers/test-helpers'

import { portfolioQueryKey, type ApiPosition } from './portfolio-queries'
import { dollars, portfolio } from './test-portfolio'
import { AT_REST_MS, usePortfolio } from './use-portfolio'

const fetchMock = vi.fn<typeof fetch>()
vi.stubGlobal('fetch', fetchMock)

const usd = (patch: Partial<ApiPosition>): ApiPosition[] => [
  { ...dollars, locked: '0.00', ...patch },
]
const answers = (positions: ApiPosition[]) =>
  fetchMock.mockImplementation(async () => json(portfolio({ positions })))

/** Asks as a screen does that has `positions` from the first paint on. */
function watch(positions: ApiPosition[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(portfolioQueryKey, portfolio({ positions }))
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return renderHook(() => usePortfolio(), { wrapper }).result
}

/** How many times it asked in the next `ms`. */
async function asksIn(ms: number) {
  const before = fetchMock.mock.calls.length
  await vi.advanceTimersByTimeAsync(ms)
  return fetchMock.mock.calls.length - before
}

describe('usePortfolio', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })
  afterEach(() => vi.useRealTimers())

  it.each([
    ['is on its way in', usd({ pending: '125.00' })],
    ['has left the bank and is not here yet', usd({ due: '125.00' })],
    ['is set aside for a request', usd({ locked: '125.00' })],
  ])('asks closely while an amount %s', async (_, moving) => {
    answers(usd({ quantity: '1484.50', value: '1484.50' }))
    const result = watch(moving)
    expect(await asksIn(2_100)).toBe(1)
    expect(result.current.data?.positions[0].quantity).toBe('1484.50')
    // It has arrived: only the prices move now
    expect(await asksIn(AT_REST_MS - 1_000)).toBe(0)
  })

  it('asks at the pace of the prices when nothing is on its way', async () => {
    answers(usd({}))
    watch(usd({}))
    expect(await asksIn(60_000)).toBe(60_000 / AT_REST_MS)
  })

  it('slows down for an amount that rests, and asks closely again when another starts to move', async () => {
    // An order that waits for a day keeps its dollars set aside
    const resting = usd({ locked: '25.00' })
    answers(resting)
    watch(resting)
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(await asksIn(AT_REST_MS)).toBe(1)

    answers(usd({ locked: '25.00', pending: '50.00' }))
    await vi.advanceTimersByTimeAsync(AT_REST_MS)
    expect(await asksIn(10_000)).toBeGreaterThanOrEqual(4)
  })

  it('stops once the server says no', async () => {
    fetchMock.mockImplementation(async () =>
      json({ type: 'about:blank', title: 'No', status: 403, code: 'NO' }, 403)
    )
    watch(usd({}))
    expect(await asksIn(AT_REST_MS + 1_000)).toBe(1)
    expect(await asksIn(5 * 60_000)).toBe(0)
  })
})
