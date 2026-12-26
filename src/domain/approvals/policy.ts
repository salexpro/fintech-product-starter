import { ROLE_PERMISSIONS, WRITE_PERMISSIONS } from '../authz/permissions'
import type { Role } from '../authz/roles'
import type { LimitLevel } from '../limits/levels'
import { ASSETS, isAssetCode } from '../money/assets'
import { parseDecimal } from '../money/decimal'
import { exitEffectOf, type TransferExit } from '../transfers/ops-gate'
import { TRANSFER_REASONS } from '../transfers/reasons'
import type { TransferState } from '../transfers/states'

/**
 * Which actions of the ops console need a second person. The setting is
 * SECOND_APPROVAL_FROM: an amount in dollars as a decimal, `0` for every
 * amount, or null for off. One ACUSD counts as one dollar.
 *
 * What it does not see: a payment split under the amount, and one person
 * with two staff accounts (docs/security.md).
 */
export type SecondApprovalFrom = string | null

/** What the setting may hold: dollars, with cents at most. */
export const SECOND_APPROVAL_FROM_PATTERN = /^(0|[1-9]\d{0,14})(\.\d{1,2})?$/

/**
 * Whether an action on this much money needs a second person. Amounts
 * are compared in minor units, at the scale of their own asset. An asset
 * that is not worth one dollar a piece cannot be compared with the
 * setting, so it always needs one.
 */
export function amountNeedsSecondPerson(
  from: SecondApprovalFrom,
  money: { asset: string; amount: bigint }
): boolean {
  if (from === null) return false
  if (!isAssetCode(money.asset)) return true
  const asset = ASSETS[money.asset]
  if (asset.kind === 'equity') return true
  return money.amount >= parseDecimal(from, asset.scale)
}

/**
 * For every reason a transfer is parked: does carrying on decide
 * something about money that the system refused to decide? Then it needs
 * a second person, as an end does. parkTransfer takes only these
 * reasons, so a new one has to answer the question here.
 */
export const CARRY_ON_DECIDES = {
  // The bank took the money back and the ledger could not book it.
  // Keeping it settled leaves the customer the money, and the platform
  // bears the loss once the bank is no longer asked
  [TRANSFER_REASONS.late_return_uncovered]: true,
  // The system refused to pay this customer. Somebody made them payable
  // again, and carrying on pays them
  [TRANSFER_REASONS.customer_not_payable]: true,
  // The transfer was cleared before its hand-over. It is handed over
  // again under the same key, and a provider that has it acts once
  [TRANSFER_REASONS.provider_retries_exhausted]: false,
  // As above, and it is the provider that refused: it is asked again
  [TRANSFER_REASONS.refused_on_retry]: false,
  // The provider is only asked where the transfer stands
  [TRANSFER_REASONS.status_checks_exhausted]: false,
  [TRANSFER_REASONS.status_unreadable]: false,
  // The payout makes the same check again. A removed address never comes
  // back, so it parks again
  [TRANSFER_REASONS.destination_removed]: false,
  // The same check again: only a satisfied record lets it go, and a
  // person who satisfies one is asked about on that action
  [TRANSFER_REASONS.travel_rule_not_satisfied]: false,
} as const satisfies Record<string, boolean>
export type ParkReason = keyof typeof CARRY_ON_DECIDES

/** Whether carrying on decides about money. A reason not known does. */
export const carryOnDecides = (reason: string | null): boolean =>
  reason !== null && Object.hasOwn(CARRY_ON_DECIDES, reason)
    ? CARRY_ON_DECIDES[reason as ParkReason]
    : true

/** Whether this way out of `parked` needs a second person. */
export function exitNeedsSecondPerson(
  from: SecondApprovalFrom,
  transfer: {
    asset: string
    amount: bigint
    parkedFrom: TransferState
    failureReason: string | null
  },
  to: TransferExit
): boolean {
  if (!amountNeedsSecondPerson(from, transfer)) return false
  return (
    exitEffectOf(transfer.parkedFrom, to) !== 'resume' ||
    carryOnDecides(transfer.failureReason)
  )
}

/** Whether a role lets its holder change something in the ops console. */
const actsOnRecords = (role: Role): boolean =>
  ROLE_PERMISSIONS[role].some((permission) =>
    WRITE_PERMISSIONS.includes(permission)
  )

/**
 * Whether putting a customer on a level needs a second person: always, while
 * the setting is on, for `raised`. No amount says how much it lets through.
 */
export const levelNeedsSecondPerson = (
  from: SecondApprovalFrom,
  to: LimitLevel
): boolean => from !== null && to === 'raised'

/**
 * Whether adding these roles needs a second person: always, while the
 * setting is on, for a role that can act. Otherwise one admin could make
 * the second person themselves. Taking a role away never does.
 */
export function grantNeedsSecondPerson(
  from: SecondApprovalFrom,
  added: readonly Role[]
): boolean {
  return from !== null && added.some(actsOnRecords)
}
