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

export function isProviderKind(value: unknown): value is ProviderKind {
  return (
    typeof value === 'string' &&
    (PROVIDER_KINDS as readonly string[]).includes(value)
  )
}
