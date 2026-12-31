import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ConvertPanel } from './ConvertPanel'
import { conversionsListQueryKey } from './queries'
import type { ApiConversion } from './types'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), prefetch: vi.fn() }),
}))

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

const conversion = (dollars: number): ApiConversion => ({
  id: `0193a5b0-7c1e-7d3a-9f4e-${String(dollars).padStart(12, '0')}`,
  direction: 'mint',
  from: 'USD',
  to: 'ACUSD',
  usdAmount: `${dollars}.00`,
  acusdAmount: `${dollars}.000000`,
  state: 'confirmed',
  displayState: 'confirmed',
  reasonCode: null,
  reason: null,
  createdAt: '2026-03-01T10:00:00.000Z',
  updatedAt: '2026-03-01T10:00:01.000Z',
  version: 2,
})

/** The page with its first conversions, as the server hands them over. */
function renderPanel(first: {
  conversions: ApiConversion[]
  nextCursor: string | null
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(conversionsListQueryKey, {
    pages: [first],
    pageParams: [null],
  })
  render(
    <QueryClientProvider client={client}>
      <ConvertPanel conversionId={null} next={null} />
    </QueryClientProvider>
  )
}

const askedForMore = () =>
  fetchMock.mock.calls
    .map(([input]) => new URL((input as Request).url))
    .filter(({ pathname }) => pathname === '/api/v1/conversions')

describe('the latest conversions', () => {
  it('leads to the older ones, and to nothing once all are there', async () => {
    fetchMock.mockImplementation(async (input) =>
      new URL((input as Request).url).pathname === '/api/v1/conversions'
        ? Response.json({
            conversions: [conversion(14), conversion(13)],
            nextCursor: null,
          })
        : never()
    )
    renderPanel({
      conversions: [19, 18, 17, 16, 15].map(conversion),
      nextCursor: 'after-the-fifth',
    })
    expect(screen.getAllByRole('link')).toHaveLength(5)
    expect(askedForMore()).toEqual([])

    await userEvent.click(screen.getByRole('button', { name: 'Show more' }))

    await waitFor(() => expect(screen.getAllByRole('link')).toHaveLength(7))
    const [asked, ...rest] = askedForMore()
    expect(rest).toEqual([])
    expect(asked.searchParams.get('cursor')).toBe('after-the-fifth')
    expect(screen.getByText('$13.00')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
    // The button is gone, so the focus is on the first line it added
    await waitFor(() => expect(screen.getAllByRole('link')[5]).toHaveFocus())
  })

  it('has no button when there are no more', () => {
    renderPanel({ conversions: [conversion(19)], nextCursor: null })
    expect(screen.getAllByRole('link')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })
})
