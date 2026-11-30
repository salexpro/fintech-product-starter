import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { capabilitiesQueryKey } from '~components/auth/use-capabilities'
import { balancesQueryKey } from '~components/balances/balances-query'
import {
  capabilitiesFor,
  type EligibilityFacts,
} from '~domain/eligibility/capabilities'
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
  options: { facts?: EligibilityFacts; onCreated?: () => void } = {}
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
  })
  return render(
    <QueryClientProvider client={client}>
      <ConvertForm onCreated={options.onCreated ?? (() => {})} />
    </QueryClientProvider>
  )
}

const amount = () => screen.getByRole('textbox', { name: 'Amount' })
const button = () =>
  screen.getByRole('button', { name: /^(Convert|Enter|Converting)/ })

describe('ConvertForm', () => {
  it('asks for an amount, then offers the conversion with what it gives', async () => {
    renderForm()
    expect(button()).toHaveTextContent('Enter an amount')
    await userEvent.type(amount(), '40')
    expect(button()).toHaveTextContent('Convert to ACUSD')
    expect(button()).toBeEnabled()
    expect(screen.getByText('You get').parentElement).toHaveTextContent(
      '40.00 ACUSD'
    )
  })

  it('checks a burn against the ACUSD held', async () => {
    renderForm()
    await userEvent.click(screen.getByRole('tab', { name: 'ACUSD to dollars' }))
    await userEvent.type(amount(), '12.51')
    expect(button()).toBeDisabled()
    expect(button()).toHaveAccessibleDescription(
      'You do not have enough ACUSD for this.'
    )
    await userEvent.clear(amount())
    await userEvent.type(amount(), '12.50')
    expect(button()).toHaveTextContent('Convert to dollars')
    expect(button()).toBeEnabled()
  })

  it('tells the smallest conversion', async () => {
    renderForm()
    await userEvent.type(amount(), '0.5')
    expect(button()).toHaveAccessibleDescription(
      'The smallest conversion is $1.00.'
    )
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
      'Your account is restricted for now. Contact support to learn more.'
    )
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
