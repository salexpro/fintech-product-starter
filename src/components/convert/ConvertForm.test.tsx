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

import { ConvertForm } from './ConvertForm'

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

const posts = () =>
  fetchMock.mock.calls
    .map(([request]) => request as Request)
    .filter((request) => request.method === 'POST')

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

const verified: EligibilityFacts = {
  customer: { status: 'active', verifiedAt: new Date('2026-03-01') },
  secondFactor: true,
}

function renderForm(
  options: {
    facts?: EligibilityFacts
    onCreated?: () => void
    /** What they have in dollars, where the test is about that. */
    dollars?: string
    /** Leave the balances out of the cache, for the form to load. */
    noBalances?: boolean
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
  if (!options.noBalances) {
    const { dollars } = options
    client.setQueryData(balancesQueryKey, {
      balances: balances.balances.map((balance) =>
        dollars && balance.asset.code === 'USD'
          ? { ...balance, available: dollars }
          : balance
      ),
    })
  }
  return render(
    <QueryClientProvider client={client}>
      <DemoCapsProvider on={options.demoCaps ?? false}>
        <ConvertForm onCreated={options.onCreated ?? (() => {})} />
      </DemoCapsProvider>
    </QueryClientProvider>
  )
}

const balances = {
  balances: [
    {
      asset: { code: 'USD', name: 'US dollar', kind: 'fiat', scale: 2 },
      available: '100.00',
      pending: '0.00',
      locked: '0.00',
    },
    {
      asset: {
        code: 'ACUSD',
        name: 'Acme USD',
        kind: 'stablecoin',
        scale: 6,
      },
      available: '12.500000',
      pending: '0.000000',
      locked: '0.000000',
    },
  ],
}

const amount = () => screen.getByRole('textbox', { name: 'Amount' })
const button = () => screen.getByRole('button', { name: /^Convert/ })
/** What the form says is wrong. Each of these is said once. */
const alerts = () => screen.queryAllByRole('alert').map((a) => a.textContent)

/** Every tab points at a panel that exists, and the active one holds the form. */
function expectTabsWithPanels() {
  for (const tab of screen.getAllByRole('tab')) {
    const panel = document.getElementById(tab.getAttribute('aria-controls')!)
    expect(panel).not.toBeNull()
    expect(panel).toHaveAttribute('role', 'tabpanel')
  }
  const active = screen.getByRole('tabpanel')
  expect(within(active).getByRole('textbox')).toBeVisible()
  expect(within(active).getByRole('button', { name: /^Convert/ })).toBeVisible()
}

describe('ConvertForm', () => {
  it('names the limits in the hint, and the demo cap as the largest in demo mode', () => {
    const { unmount } = renderForm({ demoCaps: true })
    expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(
      'From $1.00 to $2,000.00 per conversion in the demo. One dollar is one ACUSD, in whole cents.'
    )
    unmount()
    renderForm()
    expect(screen.getByLabelText('Amount')).toHaveAccessibleDescription(
      'From $1.00 to $100,000.00 per conversion. One dollar is one ACUSD, in whole cents.'
    )
  })

  it.each(['5000', '999999'])(
    'names one largest amount in demo mode, the cap, for %s dollars',
    async (typed) => {
      renderForm({ demoCaps: true })
      await userEvent.type(amount(), typed)
      expect(button()).toHaveTextContent(/^Convert$/)
      await userEvent.click(button())
      expect(alerts()).toEqual([
        'In the demo, a conversion is at most $2,000.00.',
      ])
      expect(posts()).toEqual([])
    }
  )

  it('fills in with Max all they have, and in demo mode no more than the cap', async () => {
    const max = async (demoCaps: boolean) => {
      const { unmount } = renderForm({ demoCaps, dollars: '7719.79' })
      await userEvent.click(screen.getByRole('button', { name: 'Max' }))
      const value = (amount() as HTMLInputElement).value
      unmount()
      return value
    }
    expect(await max(false)).toBe('7,719.79')
    expect(await max(true)).toBe('2,000.00')
  })

  it('leaves an amount within the cap to the usual checks in demo mode', async () => {
    renderForm({ demoCaps: true })
    await userEvent.type(amount(), '50')
    expect(button()).toHaveTextContent('Convert $50.00')
  })

  it('renders the panel of each direction under its tab', async () => {
    renderForm()
    expectTabsWithPanels()
    await userEvent.click(screen.getByRole('tab', { name: 'To dollars' }))
    expectTabsWithPanels()
  })

  it('says under the field what is missing after a press, then offers the conversion with what it gives', async () => {
    renderForm()
    expect(button()).toHaveTextContent(/^Convert$/)
    expect(button()).toBeEnabled()
    expect(button()).toHaveClass('h-12', 'w-full')
    expect(alerts()).toEqual([])

    await userEvent.click(button())
    expect(alerts()).toEqual(['Enter an amount.'])
    await waitFor(() => expect(amount()).toHaveFocus())
    expect(posts()).toEqual([])

    await userEvent.type(amount(), '40')
    expect(alerts()).toEqual([])
    expect(button()).toHaveTextContent('Convert $40.00')
    expect(screen.getByText('You get').parentElement).toHaveTextContent(
      '40.00 ACUSD'
    )
  })

  it('checks a burn against the ACUSD held, and names what it takes', async () => {
    renderForm()
    await userEvent.click(screen.getByRole('tab', { name: 'To dollars' }))
    await userEvent.type(amount(), '12.51')
    expect(button()).toHaveTextContent(/^Convert$/)
    await userEvent.click(button())
    expect(alerts()).toEqual(['You do not have enough ACUSD for this.'])
    expect(posts()).toEqual([])

    await userEvent.clear(amount())
    await userEvent.type(amount(), '12.50')
    expect(alerts()).toEqual([])
    expect(button()).toHaveTextContent('Convert 12.50 ACUSD')
  })

  it('says when the balance did not load, and loads it again on request', async () => {
    let reads = 0
    fetchMock.mockImplementation(async (input) => {
      const request = input as Request
      if (new URL(request.url).pathname !== '/api/v1/balances') return never()
      reads += 1
      return new Response(
        JSON.stringify(
          reads === 1
            ? {
                type: 'about:blank',
                title: 'Error',
                status: 503,
                code: 'SERVICE_UNAVAILABLE',
                detail: 'No.',
              }
            : balances
        ),
        {
          status: reads === 1 ? 503 : 200,
          headers: {
            'content-type':
              reads === 1 ? 'application/problem+json' : 'application/json',
          },
        }
      )
    })
    renderForm({ noBalances: true })
    await waitFor(() =>
      expect(button()).toHaveAccessibleDescription('Your balance did not load.')
    )
    expect(button()).toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(button()).toBeEnabled())
    expect(reads).toBe(2)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('names the directions in words short enough for a phone', () => {
    renderForm()
    // Two short labels fit side by side at 320 pixels
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'To ACUSD',
      'To dollars',
    ])
    expect(screen.getByRole('tablist')).toHaveAccessibleName('What to convert')
  })

  it('says why a paste was refused, on the field', async () => {
    renderForm()
    await userEvent.click(amount())
    await userEvent.paste('ten dollars')
    expect(amount()).toHaveValue('')
    expect(amount()).toHaveAccessibleDescription(
      expect.stringContaining('Nothing was pasted: that is not an amount.')
    )
  })

  it('tells the smallest conversion', async () => {
    renderForm()
    await userEvent.type(amount(), '0.5')
    await userEvent.click(button())
    expect(alerts()).toEqual(['The smallest conversion is $1.00.'])
    expect(posts()).toEqual([])
  })

  it('is closed for an account that may not convert', () => {
    renderForm({
      facts: {
        customer: { status: 'restricted', verifiedAt: new Date() },
        secondFactor: true,
      },
    })
    expect(button()).toBeDisabled()
    expect(button()).toHaveAccessibleDescription(
      'Your account is paused. You can see everything and move nothing. Contact support.'
    )
    // On screen the line over the page says it, and nothing here repeats it
    expect(
      screen.getByText(
        'Your account is paused. You can see everything and move nothing. Contact support.'
      )
    ).toHaveClass('sr-only')
  })

  it('loads the balances again after a 409 for missing money, and says it once', async () => {
    let balanceReads = 0
    fetchMock.mockImplementation(async (input) => {
      const request = input as Request
      if (request.method === 'POST') {
        return new Response(
          JSON.stringify({
            type: 'about:blank',
            title: 'Conflict',
            status: 409,
            code: 'CONVERSION_INSUFFICIENT_FUNDS',
            detail: 'You do not have that much available.',
          }),
          {
            status: 409,
            headers: { 'content-type': 'application/problem+json' },
          }
        )
      }
      if (new URL(request.url).pathname === '/api/v1/balances') {
        balanceReads += 1
        // Spent elsewhere since the form loaded them
        return new Response(
          JSON.stringify({
            balances: [
              {
                asset: {
                  code: 'USD',
                  name: 'US dollar',
                  kind: 'fiat',
                  scale: 2,
                },
                available: '5.00',
                pending: '0.00',
                locked: '0.00',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return never()
    })
    renderForm()
    await userEvent.type(amount(), '40')
    await userEvent.click(button())

    // Under the amount, in the words of the server, and nowhere else
    const refusal = 'You do not have that much available.'
    await waitFor(() => expect(alerts()).toEqual([refusal]))
    await waitFor(() => expect(amount()).toHaveFocus())
    await waitFor(() => expect(balanceReads).toBe(1))
    // Checked against the balance the ledger has now: nothing more is
    // sent, and it still says it once
    await waitFor(() => expect(button()).not.toHaveTextContent('40'))
    await userEvent.click(button())
    expect(posts()).toHaveLength(1)
    expect(alerts()).toEqual([refusal])
  })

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
              errors: [{ path: 'amount', message: 'Whole cents only' }],
            }),
            {
              status: 422,
              headers: { 'content-type': 'application/problem+json' },
            }
          )
    )
    renderForm()
    await userEvent.type(amount(), '40')
    await userEvent.click(button())
    await waitFor(() => expect(amount()).toHaveFocus())
    expect(amount()).toHaveAccessibleDescription(
      expect.stringContaining('Whole cents only')
    )
  })

  it('makes one conversion for two clicks in one tick', async () => {
    const onCreated = vi.fn()
    let created = 0
    fetchMock.mockImplementation(async (request) => {
      if ((request as Request).method !== 'POST') return never()
      created += 1
      return new Response(
        JSON.stringify({
          conversion: {
            id: `b2c3d4e5-0000-4000-8000-00000000000${created}`,
            state: 'locked',
          },
        }),
        { status: 201, headers: { 'content-type': 'application/json' } }
      )
    })
    renderForm({ onCreated })
    await userEvent.type(amount(), '40')
    const press = button()
    // Two clicks before React renders again
    press.click()
    press.click()
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(posts()).toHaveLength(1)
    expect(onCreated).toHaveBeenCalledTimes(1)
  })

  it('sends one request under one key, and hands on the conversion the server made', async () => {
    const onCreated = vi.fn()
    const conversion = {
      id: 'b2c3d4e5-0000-4000-8000-000000000001',
      state: 'locked',
    }
    fetchMock.mockImplementation(async (request) =>
      (request as Request).method === 'POST'
        ? new Response(JSON.stringify({ conversion }), {
            status: 201,
            headers: { 'content-type': 'application/json' },
          })
        : never()
    )
    renderForm({ onCreated })
    await userEvent.type(amount(), '40')
    await userEvent.click(button())

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(conversion))
    expect(posts()).toHaveLength(1)
    const [request] = posts()
    expect(new URL(request.url).pathname).toBe('/api/v1/conversions')
    expect(request.headers.get(IDEMPOTENCY_KEY_HEADER)).toMatch(
      /^[0-9a-f-]{36}$/
    )
    expect(await request.clone().json()).toEqual({
      direction: 'mint',
      amount: '40',
    })
    // The field is empty again for the next one
    expect(amount()).toHaveValue('')
  })
})
