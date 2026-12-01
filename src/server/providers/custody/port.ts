import 'server-only'

/**
 * The custody port: what the app needs from whoever holds the
 * stablecoin and sends it to an address outside the platform. It is
 * written in the app's words (docs/providers/custody.md).
 */

/** Where a send stands. */
export const CUSTODY_STATUSES = [
  /** Handed to the network, not confirmed yet. */
  'pending',
  /** Confirmed on the network. Final. */
  'confirmed',
  /** It will not be confirmed. The tokens did not leave. */
  'failed',
] as const
export type CustodyStatus = (typeof CUSTODY_STATUSES)[number]

export interface CustodySendInput {
  /**
   * The idempotency key. It names the transfer and the step,
   * `payout:<transferId>` (providerKey), never the outbox event that
   * makes the call, so a call repeated under any event sends nothing
   * twice.
   */
  key: string
  /** The app's own id of the transfer, for the provider's records. */
  transferId: string
  asset: 'ACUSD'
  /** Minor units of ACUSD, six decimals. */
  amount: bigint
  /** Where the tokens go: 0x and 40 hexadecimal characters. */
  address: string
  /** The reading of the app's clock at the call. */
  now: Date
}

export interface CustodySend {
  /** The id of the send on the network. */
  reference: string
  status: CustodyStatus
  /**
   * Why, for a failed send, as the custodian puts it. The app maps it
   * to a reason code of its own before it stores anything, as for a
   * bank (reasonFromProvider). Never shown to a customer.
   */
  reason?: string
}

export interface CustodyPort {
  /**
   * Sends tokens to an address. Answers with the id of the send as soon
   * as it is handed to the network.
   *
   * @throws ProviderError, retryable for an outage and not for a
   * refusal that will not change
   */
  send(input: CustodySendInput): Promise<{ reference: string }>
  /**
   * Where a send stands at `now`, by the reference `send` returned.
   *
   * @throws ProviderError
   */
  getSend(reference: string, now: Date): Promise<CustodySend>
}
