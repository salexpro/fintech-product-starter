import { QueryClient } from '@tanstack/react-query'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { json, problem, renderWith } from '~components/transfers/test-helpers'

import { HoldingsCard } from './HoldingsCard'
import { portfolioQueryKey, type ApiPosition } from './portfolio-queries'
import { acme, acusd, dollars, nothing, portfolio } from './test-portfolio'

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

function renderCard(positions?: ApiPosition[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  if (positions) {
    client.setQueryData(portfolioQueryKey, portfolio({ positions }))
  }
  return renderWith(<HoldingsCard />, client)
}

/** The three columns of an asset, as text: what, its price, its value. */
function rowOf(name: string) {
  const row = screen.getByRole('link', { name }).closest('tr')!
  return [
    within(row).getByRole('rowheader'),
    ...within(row).getAllByRole('cell'),
  ].map((cell) => cell.textContent)
}

describe('HoldingsCard', () => {
  it('has a row for each asset, with how much, its price and what it is worth', () => {
    renderCard([dollars, acusd, acme])
    // On a phone the price is under the name, so the text has it twice. So
    // it has the gain, which is without its percent on a narrow one
    expect(rowOf('Acme Robotics')).toEqual([
      expect.stringContaining('2 ACME · $128.40'),
      '$128.40+0.98%',
      '$256.80Gain +$16.60 (+6.91%)+$16.60',
    ])
    expect(rowOf('Acme USD')).toEqual([
      expect.stringContaining('50.00 ACUSD'),
      '',
      '$50.00',
    ])
    expect(rowOf('US dollar')[0]).toContain('USD')
  })

  it('says what is not free only where there is something of it', () => {
    renderCard([
      { ...dollars, due: '40.00', pending: '99.00' },
      { ...acusd, locked: '0.000000' },
    ])
    const notFree = '$125.00 set aside$40.00 on its way$99.00 more on its way'
    const [what, , value] = rowOf('US dollar')
    expect(value).toBe(`$1,359.50${notFree}`)
    // Under the name on a phone, where the value has its side to itself
    expect(what).toBe(`$US dollarUSD${notFree}`)
    expect(rowOf('Acme USD')[2]).toBe('$50.00')
  })

  it('has no gain where the cost or the value is not known, or the cost is no cent', () => {
    const valueOf = (patch: Partial<typeof acme>) => {
      const { unmount } = renderCard([{ ...acme, ...patch }])
      const [, , value] = rowOf('Acme Robotics')
      unmount()
      return value
    }
    expect(valueOf({ cost: null, averagePrice: null })).toBe('$256.80')
    expect(valueOf({ value: null, price: null })).toBe('No price now')
    expect(valueOf({ cost: '0.00', value: '0.00' })).toBe('$0.00')
  })

  it('leads to where a person does something with it', () => {
    renderCard([dollars, acusd, acme])
    const hrefs = screen
      .getAllByRole('link')
      .map((link) => link.getAttribute('href'))
    expect(hrefs).toEqual(['/app/transfers', '/app/convert', '/app/trade/ACME'])
  })

  it('leaves out an asset there is nothing of, and never the dollars', () => {
    const none = { quantity: '0', available: '0', value: '0.00' }
    renderCard([
      { ...dollars, ...none, locked: '0.00' },
      { ...acusd, ...none },
      // Bought, and not here yet
      { ...acme, ...none, pending: '1.000000' },
    ])
    expect(screen.getAllByRole('link').map((l) => l.textContent)).toEqual([
      'US dollar',
      'Acme Robotics',
    ])
  })

  it('keeps an amount exact, however large', () => {
    renderCard([{ ...dollars, value: '90071992547409930.01' }])
    expect(rowOf('US dollar')[2]).toContain('$90,071,992,547,409,930.01')
  })

  it('shows an asset this build does not know, with every decimal', () => {
    renderCard([
      {
        ...acme,
        asset: { code: 'ZETA', name: 'Zeta Works', kind: 'equity', scale: 3 },
        quantity: '2.125',
      },
    ])
    expect(rowOf('Zeta Works')[0]).toContain('2.125 ZETA')
  })

  it('says so where there is no price, and makes none up', () => {
    renderCard([{ ...acme, price: null, priceDayAgo: null, value: null }])
    expect(rowOf('Acme Robotics').slice(1)).toEqual(['', 'No price now'])
  })

  it('says it is loading, and shows no number, until the server answers', () => {
    const { container } = renderCard()
    expect(screen.getByText('Loading what you hold')).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
    expect(container.textContent).not.toMatch(/\d/)
  })

  it('says so when the customer has nothing yet', () => {
    renderCard(nothing.positions)
    expect(screen.getByText('Nothing yet')).toBeVisible()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('says so when it did not load, and tries again on request', async () => {
    fetchMock.mockResolvedValueOnce(problem(503, 'SERVICE_UNAVAILABLE'))
    renderCard()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'What you hold did not load'
    )
    fetchMock.mockResolvedValueOnce(json(portfolio()))
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('table')).toBeVisible()
    expect(rowOf('US dollar')[2]).toContain('$1,359.50')
  })
})
