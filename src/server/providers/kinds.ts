import 'server-only'

import type { ProviderKind } from '~domain/providers/kinds'

// The list of kinds is in the domain, so the database schema can check
// a column against it. This file adds what only the server needs: the
// adapters of each kind and the setting that picks one. It is data
// only, so the environment check can read it at boot without loading
// any adapter.
export { isProviderKind, PROVIDER_KINDS } from '~domain/providers/kinds'
export type { ProviderKind } from '~domain/providers/kinds'

/** The adapter every kind has, and the one a kind uses unless told otherwise. */
export const MOCK_ADAPTER = 'mock'

/**
 * The adapters each kind can be set to. A real adapter is added here by
 * name and in the kind's defineProvider call as a factory, and
 * TypeScript refuses one without the other.
 *
 * The environment check takes its allowed values from this table, so a
 * name that is not listed stops the boot instead of failing a request.
 */
export const PROVIDER_ADAPTERS = {
  kyc: [MOCK_ADAPTER],
  kyb: [MOCK_ADAPTER],
  screening: [MOCK_ADAPTER],
  rails: [MOCK_ADAPTER],
  custody: [MOCK_ADAPTER],
  issuer: [MOCK_ADAPTER],
  broker: [MOCK_ADAPTER],
  marketData: [MOCK_ADAPTER],
  statements: [MOCK_ADAPTER],
  travelRule: [MOCK_ADAPTER],
  // The one kind with an adapter that is real: it needs no account and no
  // SDK, only the address of a chat that takes incoming webhooks
  alerts: [MOCK_ADAPTER, 'webhook'],
  email: [MOCK_ADAPTER],
} as const satisfies Record<
  ProviderKind,
  readonly [typeof MOCK_ADAPTER, ...string[]]
>

export type ProviderAdapterName<Kind extends ProviderKind> =
  (typeof PROVIDER_ADAPTERS)[Kind][number]

/** The environment variable that selects the adapter of each kind. */
export const PROVIDER_ENV = {
  kyc: 'KYC_PROVIDER',
  kyb: 'KYB_PROVIDER',
  screening: 'SCREENING_PROVIDER',
  rails: 'RAILS_PROVIDER',
  custody: 'CUSTODY_PROVIDER',
  issuer: 'ISSUER_PROVIDER',
  broker: 'BROKER_PROVIDER',
  marketData: 'MARKET_DATA_PROVIDER',
  statements: 'STATEMENTS_PROVIDER',
  travelRule: 'TRAVEL_RULE_PROVIDER',
  alerts: 'ALERTS_PROVIDER',
  email: 'EMAIL_PROVIDER',
} as const satisfies Record<ProviderKind, string>

export type ProviderEnvName = (typeof PROVIDER_ENV)[ProviderKind]
