import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ApiBalance } from '~lib/api/types'

import { BalancesCard } from './BalancesCard'
import { balancesQueryKey } from './balances-query'

// The card reads the cache unless a test lets a request through
const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

const usd = { code: 'USD', name: 'US dollar', kind: 'fiat', scale: 2 } as const
const acusd = {
  code: 'ACUSD',
  name: 'Acme USD',
  kind: 'stablecoin',
  scale: 6,
} as const
const nova = {
  code: 'NOVA',
  name: 'Nova Grid Power',
  kind: 'equity',
  scale: 6,
} as const

const held: ApiBalance[] = [
  { asset: usd, available: '1234.50', pending: '125.00', locked: '0.00' },
  {
    asset: acusd,
    available: '50.000000',
    pending: '0.000000',
    locked: '12.345678',
  },
  {
    asset: nova,
    available: '1.500000',
    pending: '0.000000',
    locked: '0.000000',
  },
]

function renderCard(balances?: ApiBalance[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  if (balances) client.setQueryData(balancesQueryKey, { balances })
  return render(
    <QueryClientProvider client={client}>
      <BalancesCard />
    </QueryClientProvider>
  )
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

const rowOf = (code: string) =>
  screen.getByRole('row', { name: new RegExp(`^${code}\\b`) })

/** The three figures of one asset, as their columns show them. */
function amountsOf(code: string) {
  const [available, pending, locked] = within(rowOf(code)).getAllByRole('cell')
  // The first cell also holds the phone layout, under the amount itself
  return [
    available.firstElementChild?.textContent,
    pending.textContent,
    locked.textContent,
  ]
}

/** The same figures as a phone shows them: stacked under Available. */
const compactOf = (code: string) =>
  [...rowOf(code).querySelectorAll('[data-compact] > div')].map(
    (line) => line.textContent
  )

describe('BalancesCard', () => {
  it('says it is loading, and shows no number, until the server answers', () => {
    const { container } = renderCard()
    expect(
      screen.getByRole('heading', { name: 'Balances', level: 2 })
    ).toBeVisible()
    expect(screen.getByText('Loading your balances')).toBeInTheDocument()
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
    expect(container.textContent).not.toMatch(/\d/)
  })

  it('shows what the server sent, one row per asset', () => {
    renderCard(held)
    expect(
      screen.getByRole('table', { name: 'Your balances by asset' })
    ).toBeVisible()
    expect(
      screen.getAllByRole('columnheader').map((cell) => cell.textContent)
    ).toEqual(['Asset', 'Available', 'Pending', 'Locked'])

    expect(amountsOf('USD')).toEqual(['$1,234.50', '$125.00', '$0.00'])
    // Six decimals when they carry something, two when they do not
    expect(amountsOf('ACUSD')).toEqual(['50.00', '0.00', '12.345678'])
    expect(amountsOf('NOVA')).toEqual(['1.5', '0', '0'])
    expect(screen.getByText('Nova Grid Power')).toBeVisible()
  })

  it('stacks pending and locked under available for a phone, and hides their columns there', () => {
    renderCard(held)
    expect(compactOf('USD')).toEqual(['Pending$125.00', 'Locked$0.00'])
    expect(compactOf('ACUSD')).toEqual(['Pending0.00', 'Locked12.345678'])

    // One of the two is shown at any width: the stack below `sm`, the
    // columns from `sm` up
    expect(rowOf('USD').querySelector('[data-compact]')).toHaveClass(
      'sm:hidden'
    )
    const [, pending, locked] = within(rowOf('USD')).getAllByRole('cell')
    for (const cell of [pending, locked]) {
      expect(cell).toHaveClass('hidden', 'sm:table-cell')
    }
    const [, , pendingHead, lockedHead] = screen.getAllByRole('columnheader')
    for (const cell of [pendingHead, lockedHead]) {
      expect(cell).toHaveClass('hidden', 'sm:table-cell')
    }
  })

  it('keeps an amount exact, however large', () => {
    renderCard([
      {
        asset: usd,
        available: '90071992547409930.01',
        pending: '0.00',
        locked: '0.00',
      },
    ])
    expect(amountsOf('USD')[0]).toBe('$90,071,992,547,409,930.01')
  })

  it('shows an asset this build does not know, with every decimal', () => {
    renderCard([
      {
        asset: { code: 'ZETA', name: 'Zeta Works', kind: 'equity', scale: 3 },
        available: '2.125',
        pending: '0.000',
        locked: '0.000',
      },
    ])
    expect(amountsOf('ZETA')).toEqual(['2.125', '0', '0'])
  })

  it('says so when the customer holds nothing yet', () => {
    renderCard([])
    expect(screen.getByText('No balances yet')).toBeVisible()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('says so when the balances did not load, and tries again on request', async () => {
    fetchMock.mockResolvedValueOnce(
      json(
        {
          type: 'about:blank',
          title: 'Service Unavailable',
          status: 503,
          code: 'SERVICE_UNAVAILABLE',
          detail: 'The service is not available right now. Try again shortly.',
        },
        503
      )
    )
    renderCard()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Your balances did not load')
    expect(alert).toHaveTextContent('The service is not available right now.')
    expect(screen.queryByRole('table')).toBeNull()

    fetchMock.mockResolvedValueOnce(json({ balances: held.slice(0, 1) }))
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByRole('table')).toBeVisible()
    expect(amountsOf('USD')[0]).toBe('$1,234.50')
  })

  it('loads through the typed client, from the balances route', async () => {
    fetchMock.mockResolvedValueOnce(json({ balances: held }))
    renderCard()
    expect(await screen.findByRole('table')).toBeVisible()
    const request = fetchMock.mock.calls[0][0] as Request
    expect(new URL(request.url).pathname).toBe('/api/v1/balances')
    expect(request.method).toBe('GET')
  })

  describe('while money is on its way', () => {
    const answer = (balances: ApiBalance[]) =>
      Promise.resolve(
        new Response(JSON.stringify({ balances }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      )
    const settled: ApiBalance[] = [
      { asset: usd, available: '1359.50', pending: '0.00', locked: '0.00' },
    ]
    const pending: ApiBalance[] = [
      { asset: usd, available: '1234.50', pending: '125.00', locked: '0.00' },
    ]

    beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
    afterEach(() => vi.useRealTimers())

    it('asks again by itself, and shows the money once it has arrived', async () => {
      fetchMock.mockImplementation(() => answer(settled))
      renderCard(pending)
      expect(fetchMock).not.toHaveBeenCalled()
      // A deposit settles in the background: no reload, no press
      await vi.advanceTimersByTimeAsync(2_100)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(await screen.findByText('$1,359.50')).toBeVisible()
      // Nothing is on its way now, so it stops asking
      await vi.advanceTimersByTimeAsync(120_000)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('asks again while an amount is set aside for a request, too', async () => {
      fetchMock.mockImplementation(() => answer(settled))
      renderCard([
        { asset: usd, available: '100.00', pending: '0.00', locked: '25.00' },
      ])
      await vi.advanceTimersByTimeAsync(2_100)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('asks closely again when new money starts moving beside an amount that rests', async () => {
      // An order that rests for a day keeps its dollars set aside
      const resting: ApiBalance[] = [
        { asset: usd, available: '100.00', pending: '0.00', locked: '25.00' },
      ]
      const withDeposit: ApiBalance[] = [
        { asset: usd, available: '100.00', pending: '50.00', locked: '25.00' },
      ]
      fetchMock.mockImplementation(() => answer(resting))
      renderCard(resting)
      // Twelve minutes on, nothing has changed: it asks once a minute
      await vi.advanceTimersByTimeAsync(12 * 60_000)
      const before = fetchMock.mock.calls.length
      await vi.advanceTimersByTimeAsync(10_000)
      expect(fetchMock.mock.calls.length).toBe(before)

      // A deposit shows up at the next look, and is followed closely
      fetchMock.mockImplementation(() => answer(withDeposit))
      await vi.advanceTimersByTimeAsync(60_000)
      const seen = fetchMock.mock.calls.length
      await vi.advanceTimersByTimeAsync(10_000)
      expect(fetchMock.mock.calls.length - seen).toBeGreaterThanOrEqual(3)
    })

    it('does not ask again when every balance is at rest', async () => {
      renderCard(settled)
      await vi.advanceTimersByTimeAsync(120_000)
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })
})
