import type { AssetCode } from '../money/assets'

/**
 * A transfer: money that crosses the edge of the platform. A deposit
 * brings it in from a bank. A withdrawal sends it out, to a bank or to
 * an address outside the platform.
 *
 * This folder holds the rules as pure TypeScript: the states a
 * transfer moves through, what a customer is shown, the limits and the
 * words for a failure. The code that writes rows, posts journals and
 * calls providers is in src/server/transfers.
 */
export const TRANSFER_KINDS = ['deposit', 'withdrawal'] as const
export type TransferKind = (typeof TRANSFER_KINDS)[number]

/** How the money travels. */
export const TRANSFER_RAILS = [
  /** A bank transfer, in dollars. */
  'bank',
  /** A send on chain, in the stablecoin. */
  'chain',
] as const
export type TransferRail = (typeof TRANSFER_RAILS)[number]

/** The name the outbox and the transitions log know a transfer by. */
export const TRANSFER_AGGREGATE = 'transfer'

/** The one asset each rail carries. */
export const RAIL_ASSETS = {
  bank: 'USD',
  chain: 'ACUSD',
} as const satisfies Record<TransferRail, AssetCode>

export type TransferAsset = (typeof RAIL_ASSETS)[TransferRail]

export function isTransferKind(value: unknown): value is TransferKind {
  return (
    typeof value === 'string' &&
    (TRANSFER_KINDS as readonly string[]).includes(value)
  )
}

export function isTransferRail(value: unknown): value is TransferRail {
  return (
    typeof value === 'string' &&
    (TRANSFER_RAILS as readonly string[]).includes(value)
  )
}

/**
 * The codes the API answers with when it refuses a transfer for a
 * reason of the transfer itself. Who may move money at all is the
 * business of src/domain/eligibility.
 */
export const TRANSFER_ERROR_CODES = {
  /** The customer does not have the amount available. */
  insufficient_funds: 'INSUFFICIENT_FUNDS',
  /** The address was added too recently to send to yet. */
  destination_cooling_off: 'DESTINATION_COOLING_OFF',
  /** The customer already has this address on their list. */
  destination_exists: 'DESTINATION_EXISTS',
  /** The address was added before the app asked who receives there. */
  destination_details_needed: 'DESTINATION_DETAILS_NEEDED',
} as const

export type TransferErrorCode =
  (typeof TRANSFER_ERROR_CODES)[keyof typeof TRANSFER_ERROR_CODES]
