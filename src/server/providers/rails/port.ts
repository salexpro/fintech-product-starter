import 'server-only'

/**
 * The rails port: what the app needs from whoever moves dollars to and
 * from a bank. It is written in the app's words. Nothing outside an
 * adapter knows which company is behind it (docs/providers/rails.md).
 */

/** Where the provider says a transfer stands. */
export const RAILS_STATUSES = [
  /** Taken, and still on its way. */
  'pending',
  /** The money arrived. A bank can still send it back afterwards. */
  'settled',
  /** The bank sent it back, before or after it settled. */
  'returned',
  /** It will not happen. */
  'failed',
] as const
export type RailsStatus = (typeof RAILS_STATUSES)[number]

export interface RailsSubmitInput {
  /**
   * The idempotency key. It names the transfer and the step,
   * `deposit:<transferId>` or `payout:<transferId>` (providerKey), never
   * the outbox event that makes the call, so a call repeated under any
   * event is recognised and answered with the first result.
   */
  key: string
  /** The app's own id of the transfer, for the provider's records. */
  transferId: string
  /** Bank transfers are in dollars. */
  asset: 'USD'
  /** Cents. */
  amount: bigint
  /** The linked bank account, by the id the app keeps for it. */
  fundingSourceId: string
  /** The reading of the app's clock at the call. */
  now: Date
}

export interface RailsAccepted {
  /** The provider's own id for the transfer. Stored, and asked about later. */
  reference: string
}

export interface RailsTransfer {
  reference: string
  status: RailsStatus
  /**
   * Why, for a transfer that was returned or failed, as the provider
   * puts it: a code in upper snake case, a bank's own return code such
   * as `R01-NSF`, or words. The app maps it to a reason code of its
   * own before it stores anything (reasonFromProvider in
   * src/domain/transfers/reasons.ts) and keeps these words for staff.
   * Never shown to a customer.
   */
  reason?: string
}

export interface RailsPort {
  /**
   * Asks the bank to pull a deposit from the customer's linked account.
   *
   * @throws ProviderError, retryable for an outage and not for a
   * refusal that will not change
   */
  submitDeposit(input: RailsSubmitInput): Promise<RailsAccepted>
  /**
   * Asks the bank to pay a withdrawal out to the customer's linked
   * account.
   *
   * @throws ProviderError, as submitDeposit
   */
  submitPayout(input: RailsSubmitInput): Promise<RailsAccepted>
  /**
   * Where a transfer stands at `now`, by the reference a submit
   * returned.
   *
   * @throws ProviderError
   */
  getTransfer(reference: string, now: Date): Promise<RailsTransfer>
}
