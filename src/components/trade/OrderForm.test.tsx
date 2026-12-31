import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { capabilitiesQueryKey } from '~components/auth/use-capabilities'
import { balancesQueryKey } from '~components/balances/balances-query'
import {
  capabilitiesFor,
  type EligibilityFacts,
} from '~domain/eligibility/capabilities'
import { DemoCapsProvider } from '~components/demo/demo-caps'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'

import { OrderForm } from './OrderForm'
import { quoteQueryOptions } from './queries'

const push = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))

// Reads come from the cache, and the price asked for again never
// answers. A test lets a write through when it wants one.
const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

/** The writes the form sent: the price refreshes are left out. */
const posts = () =>
  fetchMock.mock.calls
    .map(([request]) => request as Request)
    .filter((request) => request.method === 'POST')

beforeEach(() => {
  push.mockReset()
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

const verified: EligibilityFacts = {
  customer: { status: 'active', verifiedAt: new Date('2026-03-01') },
  secondFactor: true,
}
const unverified: EligibilityFacts = {
  customer: { status: 'active', verifiedAt: null },
  secondFactor: true,
}

const usd = { code: 'USD', name: 'US dollar', kind: 'fiat', scale: 2 } as const
const acme = {
  code: 'ACME',
  name: 'Acme Robotics',
  kind: 'equity',
  scale: 6,
} as const

function renderForm(
  options: {
    facts?: EligibilityFacts
    dollars?: string
    shares?: string
    /** Leave the price out of the cache, for the form to load. */
    noQuote?: boolean
    /** As the customer area renders it in demo mode. */
    demoCaps?: boolean
  } = {}
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(capabilitiesQueryKey, {
    capabilities: capabilitiesFor(options.facts ?? verified),
  })
  client.setQueryData(balancesQueryKey, {
    balances: [
      {
        asset: usd,
        available: options.dollars ?? '1000.00',
        pending: '0.00',
        locked: '0.00',
      },
      {
        asset: acme,
        available: options.shares ?? '0.000000',
        pending: '0.000000',
        locked: '0.000000',
      },
    ],
  })
  if (!options.noQuote) {
    client.setQueryData(quoteQueryOptions('ACME').queryKey, quote)
  }
  return render(
    <QueryClientProvider client={client}>
      <DemoCapsProvider on={options.demoCaps ?? false}>
        <OrderForm symbol="ACME" />
      </DemoCapsProvider>
    </QueryClientProvider>
  )
}

const quote = {
  symbol: 'ACME',
  price: '128.4000',
  asOf: '2026-03-01T10:00:00.000Z',
  validUntil: '2026-03-01T10:00:05.000Z',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

const sharesField = () => screen.getByRole('textbox', { name: 'Shares' })
const button = () => screen.getByRole('button', { name: /^(Buy|Sell)/ })
/** What the form says is wrong. Each of these is said once. */
const alerts = () => screen.queryAllByRole('alert').map((a) => a.textContent)

const problem = (status: number, code: string) =>
  json(
    { type: 'about:blank', title: 'Error', status, code, detail: 'No.' },
    status
  )

/** Every tab points at a panel that exists, and the active one holds the form. */
function expectTabsWithPanels() {
  for (const tab of screen.getAllByRole('tab')) {
    const panel = document.getElementById(tab.getAttribute('aria-controls')!)
    expect(panel).not.toBeNull()
    expect(panel).toHaveAttribute('role', 'tabpanel')
  }
  const active = screen.getByRole('tabpanel')
  expect(within(active).getByRole('textbox')).toBeVisible()
  expect(
    within(active).getByRole('button', { name: /^(Buy|Sell)/ })
  ).toBeVisible()
}

describe('OrderForm', () => {
  it('names the demo cap on shares in demo mode, and nothing otherwise', () => {
    const { unmount } = renderForm({ demoCaps: true })
    expect(sharesField()).toHaveAccessibleDescription(
      /At most 25 shares per order in the demo\.$/
    )
    unmount()
    renderForm()
    expect(sharesField()).not.toHaveAccessibleDescription(/demo/)
  })

  it('says the demo cap under the field when an order is past it, in demo mode', async () => {
    renderForm({ demoCaps: true })
    await userEvent.type(sharesField(), '30')
    expect(button()).toHaveTextContent('Buy ACME')
    expect(button()).toBeEnabled()

    await userEvent.click(button())
    expect(sharesField()).toHaveAccessibleDescription(
      expect.stringContaining('In the demo, an order is at most 25 shares.')
    )
    expect(alerts()).toEqual(['In the demo, an order is at most 25 shares.'])
    expect(posts()).toEqual([])
  })

  it('fills in with Max all their shares, and in demo mode no more than the cap', async () => {
    const max = async (demoCaps: boolean) => {
      const { unmount } = renderForm({ demoCaps, shares: '40.500000' })
      await userEvent.click(screen.getByRole('tab', { name: 'Sell' }))
      await userEvent.click(screen.getByRole('button', { name: 'Max' }))
      const value = (sharesField() as HTMLInputElement).value
      unmount()
      return value
    }
    expect(await max(false)).toBe('40.50')
    expect(await max(true)).toBe('25.00')
  })

  it('says the cash there is to buy with, and the shares there are to sell', async () => {
    renderForm({ dollars: '1234.50', shares: '3.000000' })
    expect(sharesField()).toHaveAccessibleDescription('Available 1,234.50 USD')
    await userEvent.click(screen.getByRole('tab', { name: 'Sell' }))
    expect(screen.queryByText(/USD$/)).toBeNull()
    expect(screen.getByText(/^You can sell/)).toHaveTextContent(
      'You can sell 3.00 ACME'
    )
  })

  it('renders the panel of each side under its tab', async () => {
    renderForm()
    expectTabsWithPanels()
    await userEvent.click(screen.getByRole('tab', { name: 'Sell' }))
    expectTabsWithPanels()
  })

  it('says under the field what is missing after a press, then offers the order with its cost', async () => {
    renderForm()
    expect(button()).toHaveTextContent('Buy ACME')
    expect(button()).toBeEnabled()
    expect(alerts()).toEqual([])

    await userEvent.click(button())
    expect(alerts()).toEqual(['Enter how many shares.'])
    expect(sharesField()).toHaveAccessibleDescription(
      expect.stringContaining('Enter how many shares.')
    )
    await waitFor(() => expect(sharesField()).toHaveFocus())
    expect(posts()).toEqual([])

    await userEvent.type(sharesField(), '2')
    expect(alerts()).toEqual([])
    expect(button()).toHaveTextContent('Buy 2 ACME')
    expect(screen.getByText('Estimated cost').parentElement).toHaveTextContent(
      '$256.80'
    )
    expect(
      screen.getByText('Set aside until it ends').parentElement
    ).toHaveTextContent('$261.94')
  })

  it('says when the dollars are not enough, and does not send', async () => {
    renderForm({ dollars: '100.00' })
    await userEvent.type(sharesField(), '1')
    // It cannot be placed, so the button does not say it can
    expect(button()).toHaveTextContent('Buy ACME')
    await userEvent.click(button())
    expect(alerts()).toEqual(['You do not have enough dollars for this order.'])
    expect(posts()).toEqual([])
  })

  it('sells only the shares the customer holds', async () => {
    renderForm({ shares: '1.500000' })
    await userEvent.click(screen.getByRole('tab', { name: 'Sell' }))
    await userEvent.type(sharesField(), '2')
    await userEvent.click(button())
    expect(alerts()).toEqual(['You do not have that many ACME shares to sell.'])
    expect(posts()).toEqual([])
    await userEvent.clear(sharesField())
    await userEvent.type(sharesField(), '1.5')
    expect(alerts()).toEqual([])
    expect(button()).toHaveTextContent('Sell 1.5 ACME')
  })

  it('says why a paste was refused, on the field, until the next change', async () => {
    renderForm()
    await userEvent.click(sharesField())
    await userEvent.paste('1,000')
    expect(sharesField()).toHaveValue('')
    expect(sharesField()).toHaveAccessibleDescription(
      expect.stringContaining(
        'Nothing was pasted: 1,000 could be read two ways.'
      )
    )
    expect(sharesField()).toHaveAttribute('aria-invalid', 'true')

    await userEvent.type(sharesField(), '2')
    expect(sharesField()).not.toHaveAttribute('aria-invalid')
  })

  it('asks for a price for a limit order, with everything else that is missing', async () => {
    renderForm()
    await userEvent.click(screen.getByRole('radio', { name: /Limit/ }))
    await userEvent.click(button())
    expect(alerts()).toEqual(['Enter how many shares.', 'Enter your price.'])

    await userEvent.type(sharesField(), '1')
    await userEvent.click(button())
    const price = screen.getByRole('textbox', { name: 'Limit price' })
    expect(alerts()).toEqual(['Enter your price.'])
    await waitFor(() => expect(price).toHaveFocus())

    await userEvent.type(price, '120')
    expect(alerts()).toEqual([])
    expect(button()).toHaveTextContent('Buy 1 ACME')
    expect(screen.getByText('Your price').parentElement).toHaveTextContent(
      '$120.0000'
    )
    expect(posts()).toEqual([])
  })

  it('says when the price did not load, and loads it again on request', async () => {
    let quoteReads = 0
    fetchMock.mockImplementation(async (input) => {
      const request = input as Request
      if (new URL(request.url).pathname !== '/api/v1/instruments/ACME/quote') {
        return never()
      }
      quoteReads += 1
      return quoteReads === 1 ? problem(503, 'PRICE_UNAVAILABLE') : json(quote)
    })
    renderForm({ noQuote: true })
    await waitFor(() =>
      expect(button()).toHaveAccessibleDescription(
        'The price or your balance did not load.'
      )
    )
    expect(button()).toBeDisabled()
    expect(button()).not.toHaveAttribute('aria-busy', 'true')

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(button()).toBeEnabled())
    expect(button()).toHaveTextContent('Buy ACME')
    expect(quoteReads).toBe(2)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('leaves it to the line over the page to say that the account is paused', async () => {
    renderForm({
      facts: {
        customer: { status: 'restricted', verifiedAt: new Date() },
        secondFactor: true,
      },
    })
    const reason = await screen.findByText(
      'Your account is paused. You can see everything and move nothing. Contact support.'
    )
    expect(reason).toHaveClass('sr-only')
  })

  it('is closed, with the reason, for an account that may not trade', async () => {
    renderForm({ facts: unverified })
    await userEvent.type(sharesField(), '1').catch(() => {})
    expect(button()).toBeDisabled()
    expect(button()).toHaveAccessibleDescription(
      'Finish verification first. Until then you cannot move money.'
    )
  })

  it('sends one request under one key, and opens the order the server made', async () => {
    let answer: (response: Response) => void = () => {}
    fetchMock.mockImplementation((request) =>
      (request as Request).method === 'POST'
        ? new Promise<Response>((resolve) => (answer = resolve))
        : never()
    )
    renderForm()
    await userEvent.type(sharesField(), '2')
    await userEvent.click(button())

    await waitFor(() => expect(button()).toHaveAttribute('aria-busy', 'true'))
    expect(button()).toHaveTextContent('Buy 2 ACME')
    expect(posts()).toHaveLength(1)
    const [request] = posts()
    expect(new URL(request.url).pathname).toBe('/api/v1/orders')
    expect(request.headers.get(IDEMPOTENCY_KEY_HEADER)).toMatch(
      /^[0-9a-f-]{36}$/
    )
    expect(await request.clone().json()).toEqual({
      symbol: 'ACME',
      side: 'buy',
      type: 'market',
      quantity: '2',
    })
    // A second press while it is on its way sends nothing
    await userEvent.click(button())
    expect(posts()).toHaveLength(1)

    answer(json({ order: { id: 'a3d2c1b0-0000-4000-8000-000000000001' } }, 201))
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith(
        '/app/orders/a3d2c1b0-0000-4000-8000-000000000001'
      )
    )
  })

  it.each([
    [
      'buy',
      'ORDER_INSUFFICIENT_FUNDS',
      'You do not have enough dollars available for this order.',
    ],
    [
      'sell',
      'ORDER_INSUFFICIENT_SHARES',
      'You do not have enough shares available for this order.',
    ],
  ] as const)(
    'loads the balances again after a %s refused for %s, and says it once',
    async (side, code, reason) => {
      let balanceReads = 0
      fetchMock.mockImplementation(async (input) => {
        const request = input as Request
        if (request.method === 'POST') {
          return json(
            {
              type: 'about:blank',
              title: 'Conflict',
              status: 409,
              code,
              detail: reason,
            },
            409
          )
        }
        if (new URL(request.url).pathname === '/api/v1/balances') {
          balanceReads += 1
          // Spent elsewhere since the form loaded them
          return json({
            balances: [
              {
                asset: usd,
                available: '10.00',
                pending: '0.00',
                locked: '0.00',
              },
              {
                asset: acme,
                available: '0.500000',
                pending: '0.000000',
                locked: '0.000000',
              },
            ],
          })
        }
        return never()
      })
      renderForm({ shares: '2.000000' })
      if (side === 'sell') {
        await userEvent.click(screen.getByRole('tab', { name: 'Sell' }))
      }
      await userEvent.type(sharesField(), '1')
      await userEvent.click(button())

      // Under the field, in the words of the server, and nowhere else
      await waitFor(() => expect(alerts()).toEqual([reason]))
      expect(sharesField()).toHaveAccessibleDescription(
        expect.stringContaining(reason)
      )
      await waitFor(() => expect(sharesField()).toHaveFocus())
      await waitFor(() => expect(balanceReads).toBe(1))
      // Checked against the balance the ledger has now: nothing more is
      // sent, and it still says it once
      await waitFor(() =>
        expect(button()).toHaveTextContent(
          side === 'buy' ? 'Buy ACME' : 'Sell ACME'
        )
      )
      await userEvent.click(button())
      expect(posts()).toHaveLength(1)
      expect(alerts()).toEqual([reason])
    }
  )

  it('moves focus to the field the server refused, with its error', async () => {
    fetchMock.mockImplementation(async (request) =>
      (request as Request).method !== 'POST'
        ? never()
        : new Response(
            JSON.stringify({
              type: 'about:blank',
              title: 'Unprocessable Content',
              status: 422,
              code: 'VALIDATION_FAILED',
              detail: 'Some fields are not right.',
              errors: [
                {
                  path: 'quantity',
                  message: 'The largest order is 1000 shares',
                },
              ],
            }),
            {
              status: 422,
              headers: { 'content-type': 'application/problem+json' },
            }
          )
    )
    renderForm()
    await userEvent.type(sharesField(), '2')
    await userEvent.click(button())
    await waitFor(() => expect(sharesField()).toHaveFocus())
    expect(sharesField()).toHaveAccessibleDescription(
      expect.stringContaining('The largest order is 1000 shares')
    )
  })

  it('places one order for two clicks in one tick', async () => {
    let created = 0
    fetchMock.mockImplementation(async (request) => {
      if ((request as Request).method !== 'POST') return never()
      created += 1
      return json(
        { order: { id: `a3d2c1b0-0000-4000-8000-00000000000${created}` } },
        201
      )
    })
    renderForm()
    await userEvent.type(sharesField(), '2')
    const press = button()
    // Two clicks before React renders again
    press.click()
    press.click()
    await waitFor(() => expect(push).toHaveBeenCalled())
    // Give a second, queued send every chance to go out
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(posts()).toHaveLength(1)
    expect(push).toHaveBeenCalledTimes(1)
  })

  it('shows the refusal of the server, and sends the same request again under the same key', async () => {
    fetchMock.mockImplementation(async (request) =>
      (request as Request).method !== 'POST'
        ? never()
        : json(
            {
              type: 'about:blank',
              title: 'Service Unavailable',
              status: 503,
              code: 'PRICE_UNAVAILABLE',
              detail:
                'There is no price for this right now. Try again in a moment.',
            },
            503
          )
    )
    renderForm()
    await userEvent.type(sharesField(), '2')
    await userEvent.click(button())
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'There is no price for this right now.'
    )
    expect(push).not.toHaveBeenCalled()

    await userEvent.click(button())
    await waitFor(() => expect(posts()).toHaveLength(2))
    const [first, second] = posts().map((request) =>
      request.headers.get(IDEMPOTENCY_KEY_HEADER)
    )
    expect(second).toBe(first)
  })
})
