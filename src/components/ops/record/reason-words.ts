import { kybReasonWords } from '~components/ops/kyb/kyb-query'
import { reasonWords as kycReasonWords } from '~components/ops/kyc/kyc-query'
import type { ApprovalLapseReason } from '~domain/approvals/request'
import {
  HOLD_REJECT_NOTE_LABELS,
  HOLD_RELEASE_NOTE_LABELS,
} from '~domain/compliance/holds'
import type { ConversionReason } from '~domain/conversions/conversion'
import { CONVERSION_POLL_NOTE_LABELS } from '~domain/conversions/ops-gate'
import {
  FREEZE_REASON_LABELS,
  UNFREEZE_REASON_LABELS,
} from '~domain/customers/freeze'
import { LEVEL_NOTE_LABELS } from '~domain/limits/level-gate'
import type { OrderReason } from '~domain/orders/order'
import { ORDER_CANCEL_NOTE_LABELS } from '~domain/orders/ops-gate'
import {
  OUTBOX_REQUEUE_NOTE_LABELS,
  OUTBOX_SWITCH_NOTE_LABELS,
} from '~domain/outbox/ops-gate'
import { RESOLVE_REASON_LABELS } from '~domain/reconciliation/break'
import { transferReasonLabel } from '~domain/transfers/ops-gate'
import {
  TRAVEL_RULE_DECLINE_LABELS,
  TRAVEL_RULE_NOTE_LABELS,
  TRAVEL_RULE_REVIEW_COPY,
} from '~domain/travel-rule/ops-gate'

/**
 * Why something happened, in the words of staff, for every code the app
 * stores with a move or an audit row. The words a customer reads for the same
 * code are in the domain, and say "you" (orderReasonCopy).
 */

/** Why an order ended, for staff. */
const ORDER_REASON_LABELS: Record<OrderReason, string> = {
  BROKER_REJECTED: 'The broker turned it down',
  PRICE_MOVED: 'The price moved too far before it could fill',
  CANCELLED_BY_CUSTOMER: 'The customer cancelled it',
  TIME_EXPIRED: 'Its time ran out before it filled',
  MARKET_TIME_ENDED: 'It was still open at the end of its time',
  ACCOUNT_PAUSED: 'The account was frozen',
}

/** Why a conversion failed, for staff. */
const CONVERSION_REASON_LABELS: Record<ConversionReason, string> = {
  ISSUER_REJECTED: 'The issuer turned it down',
  CHAIN_FAILED: 'It did not complete on chain',
  ACCOUNT_PAUSED: 'The account was frozen before it went out',
}

const LAPSE_LABELS: Record<ApprovalLapseReason, string> = {
  EXPIRED: 'Nobody decided in time',
  SUBJECT_CHANGED: 'The record changed in the meantime',
}

const REVIEW_LABELS = Object.fromEntries(
  Object.entries(TRAVEL_RULE_REVIEW_COPY).map(([code, { label }]) => [
    code,
    label,
  ])
)

const LABELS: Readonly<Record<string, string>> = {
  ...LAPSE_LABELS,
  ...OUTBOX_REQUEUE_NOTE_LABELS,
  ...OUTBOX_SWITCH_NOTE_LABELS,
  ...HOLD_REJECT_NOTE_LABELS,
  ...HOLD_RELEASE_NOTE_LABELS,
  ...ORDER_CANCEL_NOTE_LABELS,
  ...CONVERSION_POLL_NOTE_LABELS,
  ...RESOLVE_REASON_LABELS,
  ...TRAVEL_RULE_NOTE_LABELS,
  ...TRAVEL_RULE_DECLINE_LABELS,
  ...REVIEW_LABELS,
  ...ORDER_REASON_LABELS,
  ...CONVERSION_REASON_LABELS,
  ...FREEZE_REASON_LABELS,
  ...UNFREEZE_REASON_LABELS,
  ...LEVEL_NOTE_LABELS,
}

/** `in_review` as "In review", for a code that reads as its own words. */
export function plainWords(code: string): string {
  const words = code.replace(/[._]+/g, ' ').trim().toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** Without a full stop: the words go into a line of facts. */
const asLabel = (sentence: string) => sentence.replace(/\.$/, '')

/**
 * A reason or a note in words. Show the code beside it (InWords): a code this
 * build does not know reads as its own words, and may say little.
 */
export function reasonInWords(code: string): string {
  if (Object.hasOwn(LABELS, code)) return LABELS[code]
  const transfer = transferReasonLabel(code)
  if (transfer) return transfer
  for (const words of [kycReasonWords(code), kybReasonWords(code)]) {
    if (words !== code) return asLabel(words)
  }
  return plainWords(code)
}
