import { ROLE_PERMISSIONS, WRITE_PERMISSIONS } from '../authz/permissions'
import type { Role } from '../authz/roles'
import type { LimitLevel } from '../limits/levels'
import { ASSETS } from '../money/assets'
import { parseDecimal } from '../money/decimal'
import { inDollars, isDollarAsset, usedCents } from '../money/dollars'
import { formatMoney } from '../money/format'
import {
  exitEffectOf,
  passesFreeze,
  type FreezeFacts,
  type TransferExit,
} from '../transfers/ops-gate'
import { TRANSFER_REASONS } from '../transfers/reasons'
import type { TransferState } from '../transfers/states'

/**
 * Which actions of the ops console need a second person. The setting is
 * SECOND_APPROVAL_FROM: an amount in dollars as a decimal, `0` for every
 * amount, or null for off. One ACUSD counts as one dollar.
 *
 * What it does not see: one person with two staff accounts
 * (docs/security.md).
 */
export type SecondApprovalFrom = string | null

/** What the setting may hold: dollars, with cents at most. */
export const SECOND_APPROVAL_FROM_PATTERN = /^(0|[1-9]\d{0,14})(\.\d{1,2})?$/

/** The setting as a sum of dollars. */
const thresholdOf = (from: string) =>
  inDollars('USD', parseDecimal(from, ASSETS.USD.scale))

/**
 * Over how long the money that one person lets through alone for one
 * customer is added up.
 */
export const ALONE_WINDOW_HOURS = 24

/**
 * Whether an action on this much money needs a second person. `alone` is
 * what the same person has let through for the same customer in the last 24
 * hours with nobody else, as a sum of dollars: a payment split into parts is
 * the whole payment. An asset that is not worth one dollar a piece cannot be
 * compared with the setting, so it always needs one.
 */
export function amountNeedsSecondPerson(
  from: SecondApprovalFrom,
  money: { asset: string; amount: bigint },
  alone = 0n
): boolean {
  if (from === null) return false
  if (!isDollarAsset(money.asset)) return true
  return inDollars(money.asset, money.amount) + alone >= thresholdOf(from)
}

/**
 * Why an action takes two people although its own amount takes one, in a
 * sentence for the person who acts. Null when that is not so.
 */
export function addedUpMessage(
  from: SecondApprovalFrom,
  money: { asset: string; amount: bigint },
  alone: bigint
): string | null {
  if (
    from === null ||
    !isDollarAsset(money.asset) ||
    amountNeedsSecondPerson(from, money) ||
    !amountNeedsSecondPerson(from, money, alone)
  ) {
    return null
  }
  const usd = (sum: bigint) => formatMoney(usedCents(sum), 'USD')
  const together = alone + inDollars(money.asset, money.amount)
  return `You released or resolved ${usd(alone)} for this customer in the last ${ALONE_WINDOW_HOURS} hours. With this it is ${usd(together)}, and from ${usd(thresholdOf(from))} on it takes two people.`
}

/**
 * For every reason a transfer is parked: does carrying on decide
 * something about money that the system refused to decide? Then it needs
 * a second person, as an end does. parkTransfer takes only these
 * reasons, so a new one has to answer the question here.
 *
 * The reason alone does not say it all: exitDecides also asks about a freeze.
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

/**
 * Whether this way out of `parked` decides about money. One that does needs a
 * second person from the amount on, and one that does not never does. Why it
 * was parked is half of the answer: a payout whose bank was down goes on for
 * one person, and not when its account was frozen meanwhile (passesFreeze).
 */
export const exitDecides = (
  transfer: FreezeFacts & {
    parkedFrom: TransferState
    failureReason: string | null
  },
  to: TransferExit
): boolean =>
  exitEffectOf(transfer.parkedFrom, to) !== 'resume' ||
  carryOnDecides(transfer.failureReason) ||
  passesFreeze(transfer, to)

/**
 * Whether putting a customer on a level needs a second person: always, while
 * the setting is on, for `raised`. No amount says how much it lets through.
 */
export const levelNeedsSecondPerson = (
  from: SecondApprovalFrom,
  to: LimitLevel
): boolean => from !== null && to === 'raised'

/** Whether a role lets its holder change something in the ops console. */
const actsOnRecords = (role: Role): boolean =>
  ROLE_PERMISSIONS[role].some((permission) =>
    WRITE_PERMISSIONS.includes(permission)
  )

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
