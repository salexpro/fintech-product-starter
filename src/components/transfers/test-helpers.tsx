import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'

import { LiveRegion } from '@acme/ui'

import { capabilitiesQueryKey } from '~components/auth/use-capabilities'
import { meQueryKey } from '~components/auth/use-me'
import { balancesQueryKey } from '~components/balances/balances-query'
import { limitsQueryKey, type Limits } from '~components/limits/limits-query'
import { limitsBody } from '~components/limits/test-helpers'
import {
  ACTIONS,
  type Capabilities,
  type Capability,
} from '~domain/eligibility/capabilities'
import { FUNDING_SOURCES } from '~domain/transfers/funding-sources'

import {
  destinationsQueryOptions,
  fundingSourcesQueryOptions,
  type ApiDestination,
  type ApiTransfer,
} from './transfer-queries'

// What the transfer components' tests share: a query cache seeded with
// what the page would have loaded, and answers in the API's shape.

export const everyAction = (capability: Capability) =>
  Object.fromEntries(
    ACTIONS.map((action) => [action, capability])
  ) as Capabilities

export interface SeedOptions {
  capabilities?: Capabilities
  /** USD available, as the balances route would send it. */
  available?: string
  /** How much may move. As good as no limit by default. */
  limits?: Limits
  stepUpEnforced?: boolean
}

export function seededClient(options: SeedOptions = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(capabilitiesQueryKey, {
    capabilities: options.capabilities ?? everyAction({ allowed: true }),
  })
  client.setQueryData(fundingSourcesQueryOptions.queryKey, {
    fundingSources: FUNDING_SOURCES.map((source) => ({ ...source })),
  })
  client.setQueryData(balancesQueryKey, {
    balances: [
      {
        asset: { code: 'USD', name: 'US dollar', kind: 'fiat', scale: 2 },
        available: options.available ?? '500.00',
        pending: '0.00',
        locked: '0.00',
      },
    ],
  })
  client.setQueryData(limitsQueryKey, options.limits ?? limitsBody())
  client.setQueryData(meQueryKey, {
    user: {
      id: 'user_jordan',
      name: 'Jordan Lee',
      email: 'jordan.lee@example.org',
      twoFactorEnabled: true,
    },
    roles: ['customer'],
    permissions: [],
    credentialKind: 'session',
    sessionExpiresAt: '2026-03-02T10:00:00.000Z',
    stepUpEnforced: options.stepUpEnforced ?? true,
  })
  return client
}

/** Renders inside the query cache and the one live region of a screen. */
export function renderWith(ui: ReactNode, client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <LiveRegion>{ui}</LiveRegion>
    </QueryClientProvider>
  )
}

/** What the screen's live region says now. */
export const announced = () =>
  document.querySelector('[data-slot="live-region"]')?.textContent ?? ''

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

export const problem = (
  status: number,
  code: string,
  extra: Record<string, unknown> = {}
) =>
  json(
    {
      type: 'about:blank',
      title: 'Problem',
      status,
      code,
      detail: 'Refused.',
      ...extra,
    },
    status
  )

export function transfer(patch: Partial<ApiTransfer> = {}): ApiTransfer {
  return {
    id: '0b6d4e55-9c1f-4a3d-8b7e-8f904f1c2a9e',
    kind: 'deposit',
    rail: 'bank',
    asset: { code: 'USD', name: 'US dollar', kind: 'fiat', scale: 2 },
    amount: '25.00',
    state: 'processing',
    final: false,
    failureCode: null,
    fundingSource: { ...FUNDING_SOURCES[0] },
    destination: null,
    createdAt: '2026-03-01T10:00:00.000Z',
    completedAt: null,
    ...patch,
  }
}

/** Types an amount and picks the first linked account. */
export async function fillTransfer(amount: string) {
  const user = userEvent.setup()
  const field = screen.getByLabelText('Amount')
  await user.clear(field)
  if (amount) await user.type(field, amount)
  await user.click(screen.getByRole('combobox'))
  await user.click(
    await screen.findByRole('option', { name: /Everyday checking/ })
  )
  return user
}

export const address = `0x${'5e'.repeat(20)}`

export function destination(
  patch: Partial<ApiDestination> = {}
): ApiDestination {
  return {
    id: 'a1b2c3d4-0000-4000-8000-000000000001',
    kind: 'chain_address',
    label: 'My wallet',
    address,
    usableAfter: '2026-03-01T10:00:00.000Z',
    usable: true,
    details: {
      heldBy: 'self_hosted',
      providerId: null,
      providerName: null,
      recipient: 'self',
    },
    recipientName: null,
    removedAt: null,
    version: 1,
    createdAt: '2026-02-28T10:00:00.000Z',
    ...patch,
  }
}

/** Two of the providers the mock can reach. */
export const PROVIDERS = [
  { id: 'harbor_demo_exchange', name: 'Harbor Demo Exchange' },
  { id: 'quarry_demo_custody', name: 'Quarry Demo Custody' },
]

/** The addresses the page would have loaded. */
export function seedDestinations(
  client: QueryClient,
  destinations: ApiDestination[],
  coolOffHours = 24
) {
  client.setQueryData(destinationsQueryOptions.queryKey, {
    destinations,
    providers: PROVIDERS,
    coolOffHours,
  })
}
