import 'server-only'

import { eq } from 'drizzle-orm'

import {
  transferClearedEvent,
  travelRuleDueEvent,
} from '~domain/transfers/events'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { rolesOf } from '~server/authz/roles'
import {
  whyItStops,
  whyNothingGoesOut,
  type AskedFor,
} from '~server/customers/standing'
import type { Executor, Tx } from '~server/db/client'
import { customers } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'
import { append } from '~server/outbox/append'
import { lockRecord } from '~server/travel-rule/store'

import { holdDestination, isDestinationRemoved } from './destinations'
import {
  failTransfer,
  moveTransfer,
  parkTransfer,
  type MoveInput,
  type Transfer,
} from './moves'

/**
 * The steps of a withdrawal between screening and the payout. They are
 * apart from the handlers because the Travel Rule takes them too, from
 * its own handler and from the ops console.
 */

/** What the caller adds to the move: why, and who when it is a person. */
type ClearMove = Pick<MoveInput, 'reason' | 'detail' | 'requestId' | 'actor'>

/**
 * Why a customer is not paid right now, or null when they may be: the
 * account is frozen or closed, or the user no longer holds the customer
 * role. It takes no lock, so it is good for a screen: the ops console asks
 * it before a person resumes a payout, to say whether it would be parked
 * again. Before money goes out, ask whyNotPaidOut.
 */
export async function whyNotPayable(
  db: Executor,
  customerId: string
): Promise<string | null> {
  const standing = await whyNothingGoesOut(db, customerId)
  if (standing !== null) return standing
  const [customer] = await db
    .select({ userId: customers.userId })
    .from(customers)
    .where(eq(customers.id, customerId))
  const roles = await rolesOf(db, customer.userId)
  return roles.includes('customer') ? null : 'the customer role was taken away'
}

/**
 * Why this payout does not go out, or null when it may. The customer is
 * held as they are until the transaction ends, so nobody is frozen, and
 * nobody loses the role, between this answer and the call to the provider
 * (src/server/customers/standing.ts). A payout that was on its way when the
 * account was frozen stops here too, also once the account goes on.
 *
 * So is the address of a send, and always after the customer
 * (docs/ledger.md#the-order-of-locks). Whether it was removed is the
 * caller's to ask next (stopIfAddressRemoved).
 */
export async function whyNotPaidOut(
  tx: Tx,
  payout: AskedFor & Pick<Transfer, 'destinationId'>
): Promise<string | null> {
  const why =
    (await whyItStops(tx, payout)) ??
    (await whyNotPayable(tx, payout.customerId))
  if (payout.destinationId !== null) {
    await holdDestination(tx, payout.destinationId)
  }
  return why
}

/**
 * Ends a send whose address the customer has removed since, with its
 * lock undone. Answers whether it did.
 *
 * Removing the address is the customer's one lever after spotting an
 * address they did not add, so it is asked at every step before the
 * custodian has the send. Where the answer has to stay true, the address is
 * held first (whyNotPaidOut).
 */
export async function stopIfAddressRemoved(
  tx: Tx,
  transfer: Transfer,
  detail?: Record<string, unknown>
): Promise<boolean> {
  if (
    transfer.destinationId === null ||
    !(await isDestinationRemoved(tx, transfer.destinationId))
  ) {
    return false
  }
  await failTransfer(tx, transfer, {
    to: 'failed',
    reason: TRANSFER_REASONS.destination_removed,
    detail: { ...detail, destinationId: transfer.destinationId },
    now: getRouteRuntime().now(),
  })
  return true
}

/**
 * Screening has cleared a withdrawal, or a person released its hold. A
 * bank payout goes on to the bank. A send to an address first waits for
 * its Travel Rule record, in `exchanging`: screening goes first so that
 * nothing about anyone is sent for a transfer the app may refuse.
 *
 * A send from before the records has none. Nothing has gone out, so it
 * fails and the money is given back.
 */
export async function clearScreened(
  tx: Tx,
  transfer: Transfer,
  move: ClearMove
): Promise<void> {
  if (transfer.rail === 'bank') return clearForPayout(tx, transfer, move)
  if (await stopIfAddressRemoved(tx, transfer, move.detail)) return
  if (!(await lockRecord(tx, transfer.id))) {
    await failTransfer(tx, transfer, {
      to: 'failed',
      reason: TRANSFER_REASONS.travel_rule_missing,
      detail: move.detail,
      now: getRouteRuntime().now(),
    })
    return
  }
  await moveTransfer(tx, transfer, { ...move, to: 'exchanging' })
  await append(tx, travelRuleDueEvent(transfer.id, 0))
}

/**
 * The move of a withdrawal to `submitting`, with the payout event that
 * follows it. A bank payout that screening cleared comes here, and a
 * send whose Travel Rule record is satisfied.
 *
 * A send to an address the customer has removed since is stopped here
 * instead: it fails with DESTINATION_REMOVED and its lock is undone.
 * The payout handler asks again, since a send can be parked here for
 * days (onTransferCleared).
 */
export async function clearForPayout(
  tx: Tx,
  transfer: Transfer,
  move: ClearMove
): Promise<void> {
  const blocked = await whyNotPaidOut(tx, transfer)
  if (await stopIfAddressRemoved(tx, transfer, move.detail)) return
  const moved = await moveTransfer(tx, transfer, { ...move, to: 'submitting' })
  if (blocked !== null) {
    // Clearing screening, releasing a hold or settling a Travel Rule
    // record decides about the transfer and not about the customer. A
    // customer whose account is frozen, or was since they asked, or who
    // lost the customer role, is not paid: nothing is sent, the money
    // stays locked and a person decides. It is parked at `submitting`. A
    // person who resumes it sends the payout, once the customer may be
    // paid again (onTransferCleared asks again).
    await parkTransfer(tx, moved, {
      now: getRouteRuntime().now(),
      reason: TRANSFER_REASONS.customer_not_payable,
      detail: { ...move.detail, because: blocked },
    })
    return
  }
  await append(tx, transferClearedEvent(transfer.id))
}
