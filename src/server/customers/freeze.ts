import 'server-only'

import type { ApprovedRequest } from '~domain/approvals/request'
import type { FreezeReason, UnfreezeReason } from '~domain/customers/freeze'
import { writeAudit } from '~server/audit/write'
import type { AuthAdapter } from '~server/auth/adapter'
import type { Tx } from '~server/db/client'
import { pauseOrders } from '~server/orders/pause'

import { lockCustomer, setCustomerStatus, type CustomerActor } from './changes'
import type { Customer } from './customers'

/**
 * Freezing an account, and letting it go on, with everything that goes
 * with it. Who may do it, and who has to agree, is decided before
 * (ops-freeze.ts): a rule that freezes accounts by itself would call
 * freezeAccount too.
 *
 * What makes nothing leave is not here. Each hand-over to a provider asks
 * about the customer first, with a lock (standing.ts). The freeze takes the
 * same row, so it waits for a hand-over that is under way, and every later
 * one finds the account frozen.
 */

interface Change {
  customerId: string
  actor: CustomerActor
  auth: AuthAdapter
  requestId?: string
}

/** What a freeze ended. */
export interface Frozen {
  customer: Customer
  /** The sessions that were open. Each of them is over. */
  sessionsEnded: number
}

/**
 * Freezes an account, in the caller's transaction:
 *
 * - The status, its transition, and an audit row at `critical`.
 * - Every session of the user ends, and with it every code they have given.
 *   The customer can sign in again, and sees everything.
 * - The broker is asked to cancel every open order.
 *
 * What is on its way to a bank, to an address or to the issuer is stopped at
 * its hand-over, by the handler that would send it. An account that is
 * frozen already stays as it is, and a closed one is refused
 * (setCustomerStatus).
 */
export async function freezeAccount(
  tx: Tx,
  input: Change & { reason: FreezeReason }
): Promise<Frozen> {
  const before = await lockCustomer(tx, input.customerId)
  const customer = await setCustomerStatus(tx, {
    ...input,
    status: 'restricted',
  })
  if (before.status === customer.status) return { customer, sessionsEnded: 0 }
  const sessionsEnded = await signOut(tx, customer, input)
  await pauseOrders(tx, customer)
  return { customer, sessionsEnded }
}

/**
 * Lets a frozen account go on, once a second person has approved it
 * (src/server/approvals/decide.ts).
 *
 * No payment goes out by this. What was on its way when the account was
 * frozen has stopped or stops at its hand-over, and waits for a decision of
 * its own (whyItStops in standing.ts).
 *
 * Every session ends once more. Whoever was in the account could sign in
 * again while it was frozen, and would otherwise be in there still, now that
 * money can leave.
 */
export async function unfreezeAccount(
  tx: Tx,
  input: Change & { reason: UnfreezeReason; approved: ApprovedRequest }
): Promise<Customer> {
  const customer = await setCustomerStatus(tx, { ...input, status: 'active' })
  await signOut(tx, customer, input)
  return customer
}

/**
 * Ends every session of the customer's user. What a code let through goes
 * with it, since a grant is good for one session. The grants themselves stay:
 * they remember which codes were used, so none of them works a second time.
 */
async function signOut(
  tx: Tx,
  customer: Customer,
  { actor, auth, requestId }: Change
): Promise<number> {
  const { userId } = customer
  const ended = await auth.sessions.revokeAll(tx, userId)
  if (ended > 0) {
    await writeAudit(tx, {
      actor,
      action: 'auth.sessions.revoked',
      entity: { type: 'user', id: userId },
      severity: 'medium',
      trigger: actor.type === 'system' ? 'system' : 'api',
      requestId,
      after: {
        revoked: ended,
        customerId: customer.id,
        status: customer.status,
      },
    })
  }
  return ended
}
