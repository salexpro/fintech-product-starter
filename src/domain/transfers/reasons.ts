/**
 * Why a transfer left the normal path, as reason codes the product
 * stores: in `transfers.failure_reason` and in the transitions log.
 *
 * These are for staff and for reports. A customer never sees one. What
 * a customer is told is worked out from them in failure.ts, and a code
 * that has to do with screening is told as nothing more than "it could
 * not be completed".
 *
 * A provider error adds codes of its own, such as PROVIDER_REJECTED,
 * which ProviderError has already checked are codes. What a provider
 * says about a transfer it returned or failed is another matter: it is
 * mapped to a code of this list first (reasonFromProvider).
 */
export const TRANSFER_REASONS = {
  /** The bank sent the transfer back. */
  returned_by_bank: 'RETURNED_BY_BANK',
  /**
   * The bank sent a settled deposit back, and the customer no longer
   * has the money. The ledger refused to take it, so a person decides.
   */
  late_return_uncovered: 'LATE_RETURN_UNCOVERED',
  /** The provider was asked as often as allowed and gave no final answer. */
  status_checks_exhausted: 'STATUS_CHECKS_EXHAUSTED',
  /** The provider's answer about the transfer could not be acted on. */
  status_unreadable: 'STATUS_UNREADABLE',
  /**
   * The provider failed in a way worth another try on every attempt
   * the outbox makes. The transfer is parked before the event dies.
   */
  provider_retries_exhausted: 'PROVIDER_RETRIES_EXHAUSTED',
  /**
   * The provider refused the hand-over for good, but not on its first
   * try. An earlier try may have reached it, so nothing is undone and
   * a person asks the provider first.
   */
  refused_on_retry: 'REFUSED_ON_RETRY',
  /**
   * The provider reported the transfer failed, with no reason or one
   * this list does not know.
   */
  provider_failed: 'PROVIDER_FAILED',
  /** A send on chain was taken, then failed on the network. */
  send_failed_on_network: 'SEND_FAILED_ON_NETWORK',
  /** A person let a held transfer go ahead. */
  screening_released: 'SCREENING_RELEASED',
  /** A person refused a held transfer. */
  screening_rejected: 'SCREENING_REJECTED',
  /**
   * The customer took the address of a send off their list before the
   * send went out. It is stopped and the amount is given back.
   */
  destination_removed: 'DESTINATION_REMOVED',
  /**
   * A held withdrawal was cleared or released, and its customer is no
   * longer active or no longer holds the customer role. Nothing is
   * sent, and a person decides.
   */
  customer_not_payable: 'CUSTOMER_NOT_PAYABLE',
  /**
   * A person sent a parked transfer back to the state it was parked
   * from, to carry on where it stopped.
   */
  resumed: 'RESUMED',
} as const

export type TransferReason =
  (typeof TRANSFER_REASONS)[keyof typeof TRANSFER_REASONS]

/** The reasons a provider gives that the product takes as they come. */
const KNOWN_PROVIDER_REASONS: Record<
  'returned' | 'failed',
  readonly TransferReason[]
> = {
  returned: [TRANSFER_REASONS.returned_by_bank],
  failed: [
    TRANSFER_REASONS.provider_failed,
    TRANSFER_REASONS.send_failed_on_network,
  ],
}

/** The reason for each outcome when the provider's is not one of ours. */
const FALLBACK_PROVIDER_REASON: Record<'returned' | 'failed', TransferReason> =
  {
    returned: TRANSFER_REASONS.returned_by_bank,
    failed: TRANSFER_REASONS.provider_failed,
  }

/** The most of a provider's own words kept for staff. */
const PROVIDER_REASON_MAX_LENGTH = 200

export interface ProviderReason {
  /** A code of this list, safe for every column that holds a reason. */
  reason: TransferReason
  /**
   * What the provider said, when it is not the code above: for the
   * `detail` of the move, for staff. Null when there is nothing more
   * to keep.
   */
  providerReason: string | null
}

/**
 * Turns what a provider says about a returned or failed transfer into
 * a reason code the product knows.
 *
 * A bank's own return codes look like `R01-NSF`, and a provider may
 * send a sentence. Neither may reach `transfers.failure_reason` or the
 * transitions log, whose CHECKs take only codes. Were it stored as it
 * came, the move would fail on every attempt, and a return would never
 * be booked: the customer would keep money the bank took back. So
 * anything this file does not know becomes the plain code for the
 * outcome, and the provider's words go next to it for staff.
 */
export function reasonFromProvider(
  outcome: 'returned' | 'failed',
  given: string | null | undefined
): ProviderReason {
  const text = (given ?? '').trim()
  const known = KNOWN_PROVIDER_REASONS[outcome].find((code) => code === text)
  if (known) return { reason: known, providerReason: null }
  return {
    reason: FALLBACK_PROVIDER_REASON[outcome],
    providerReason:
      text === '' ? null : text.slice(0, PROVIDER_REASON_MAX_LENGTH),
  }
}
