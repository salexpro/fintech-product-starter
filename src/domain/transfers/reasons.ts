/**
 * Why a transfer left the normal path, as reason codes the product
 * stores: in `transfers.failure_reason` and in the transitions log.
 *
 * These are for staff and for reports. A customer never sees one. What
 * a customer is told is worked out from them in failure.ts, and a code
 * that has to do with screening is told as nothing more than "it could
 * not be completed".
 *
 * A provider adds codes of its own, such as PROVIDER_REJECTED. Those
 * are stored as they come.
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
  /** The provider reported the transfer failed and gave no code. */
  provider_failed: 'PROVIDER_FAILED',
  /** A person let a held transfer go ahead. */
  screening_released: 'SCREENING_RELEASED',
  /** A person refused a held transfer. */
  screening_rejected: 'SCREENING_REJECTED',
  /**
   * The customer took the address of a send off their list before the
   * send went out. It is stopped and the amount is given back.
   */
  destination_removed: 'DESTINATION_REMOVED',
} as const

export type TransferReason =
  (typeof TRANSFER_REASONS)[keyof typeof TRANSFER_REASONS]
