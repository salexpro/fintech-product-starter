import 'server-only'

/**
 * Minting and burning the stablecoin. The port is what the product
 * needs from an issuer, in the product's words: turn dollars into
 * ACUSD, turn ACUSD into dollars, and say where a request stands.
 *
 * The amount is the dollar amount in cents for both, as a bigint. The
 * ACUSD amount is the same value at six decimals, so nothing rounds.
 * `now` is the reading of the clock to answer for, passed in by the
 * caller.
 */
export const ISSUER_STATUSES = [
  /** Accepted, and not final on chain yet. */
  'pending',
  /** Final on chain. */
  'confirmed',
  /** It did not complete on chain. Nothing moved. */
  'failed',
] as const
export type IssuerStatus = (typeof ISSUER_STATUSES)[number]

export interface IssuerRequest {
  /**
   * The idempotency key. A second call under the same key does nothing
   * and answers with the first request.
   */
  key: string
  /** The product's own id for the conversion. */
  conversionId: string
  /** The dollar amount, in cents. */
  usdAmount: bigint
  now: Date
}

export interface IssuerRequestStatus {
  ref: string
  status: IssuerStatus
  /**
   * Why, as a reason code, when it failed. Null otherwise. A real issuer
   * may send its own words instead: the flow keeps only its own codes
   * and puts anything else in the transition's detail as
   * `providerReason` (conversionReasonFromProvider).
   */
  reason: string | null
}

export interface IssuerPort {
  /** Asks to issue ACUSD for dollars. Answers with the issuer's reference. */
  mint(input: IssuerRequest): Promise<{ ref: string }>
  /** Asks to take ACUSD out of circulation for dollars. */
  burn(input: IssuerRequest): Promise<{ ref: string }>
  /** Where a mint or a burn stands. */
  status(ref: string, now: Date): Promise<IssuerRequestStatus>
}
