import 'server-only'

/**
 * The kinds of outside service the product talks to. Each kind sits
 * behind a port, an interface the app owns, with a mock adapter that
 * runs locally and is the default. See docs/providers/README.md.
 *
 * This file is data only, so the environment check can read it at boot
 * without loading any adapter.
 */
export const PROVIDER_KINDS = [
  /** Identity checks on a new customer. */
  'kyc',
  /** Sanctions and risk screening of a transfer. */
  'screening',
  /** Bank transfers in and out. */
  'rails',
  /** Sending stablecoin to an address on chain. */
  'custody',
  /** Minting and burning the stablecoin. */
  'issuer',
  /** Placing orders for shares. */
  'broker',
  /** Prices for the instruments. */
  'marketData',
] as const
export type ProviderKind = (typeof PROVIDER_KINDS)[number]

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
  screening: [MOCK_ADAPTER],
  rails: [MOCK_ADAPTER],
  custody: [MOCK_ADAPTER],
  issuer: [MOCK_ADAPTER],
  broker: [MOCK_ADAPTER],
  marketData: [MOCK_ADAPTER],
} as const satisfies Record<
  ProviderKind,
  readonly [typeof MOCK_ADAPTER, ...string[]]
>

export type ProviderAdapterName<Kind extends ProviderKind> =
  (typeof PROVIDER_ADAPTERS)[Kind][number]

/** The environment variable that selects the adapter of each kind. */
export const PROVIDER_ENV = {
  kyc: 'KYC_PROVIDER',
  screening: 'SCREENING_PROVIDER',
  rails: 'RAILS_PROVIDER',
  custody: 'CUSTODY_PROVIDER',
  issuer: 'ISSUER_PROVIDER',
  broker: 'BROKER_PROVIDER',
  marketData: 'MARKET_DATA_PROVIDER',
} as const satisfies Record<ProviderKind, string>

export type ProviderEnvName = (typeof PROVIDER_ENV)[ProviderKind]
