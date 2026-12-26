/**
 * The kinds of outside service the product talks to. Each kind sits
 * behind a port, an interface the app owns, with a mock adapter that
 * runs locally and is the default. See docs/providers/README.md.
 *
 * The list lives here, in the pure layer, because the database schema
 * checks a column against it and schema files cannot import server
 * code. The wiring is in src/server/providers.
 */
export const PROVIDER_KINDS = [
  /** Identity checks on a new customer. */
  'kyc',
  /** Checks of a business and the people behind it. */
  'kyb',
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
  /** Statements of the platform's bank account, to check the ledger with. */
  'statements',
  /** Travel Rule messages to the provider that receives a send. */
  'travelRule',
  /** Where a message goes when money stops moving: a chat, a pager. */
  'alerts',
  /** Mail to a person who has an account here. */
  'email',
] as const
export type ProviderKind = (typeof PROVIDER_KINDS)[number]

export function isProviderKind(value: unknown): value is ProviderKind {
  return (
    typeof value === 'string' &&
    (PROVIDER_KINDS as readonly string[]).includes(value)
  )
}

/**
 * How long the app waits for one call to a provider of each kind. A
 * call is made inside the transaction of the flow that asks, with the
 * record locked, so a vendor that hangs must not hold them open. Past
 * this the call counts as a timeout (PROVIDER_TIMEOUT), which is
 * retried like an outage with the same idempotency key. A few seconds,
 * well under the time an outbox claim is held (see STALE_CLAIM_MS).
 * A step of the Travel Rule makes up to three calls, and they share the
 * time of one (src/server/travel-rule/handler.ts).
 */
export const PROVIDER_DEADLINE_MS = {
  kyc: 5_000,
  kyb: 5_000,
  screening: 5_000,
  rails: 5_000,
  custody: 5_000,
  issuer: 5_000,
  broker: 5_000,
  marketData: 3_000,
  statements: 10_000,
  travelRule: 5_000,
  // More than the call inside gives itself (WEBHOOK_TIMEOUT_MS), so the
  // reason it says is the one that is kept
  alerts: 6_000,
  email: 5_000,
} as const satisfies Record<ProviderKind, number>
