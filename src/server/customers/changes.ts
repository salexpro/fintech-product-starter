import 'server-only'

import { and, eq, isNull, sql } from 'drizzle-orm'

import type { ApprovedRequest } from '~domain/approvals/request'
import type { AuditActorType, AuditTrigger } from '~domain/audit/types'
import {
  CUSTOMER_AGGREGATE_TYPE,
  CUSTOMER_ERROR_CODES,
  isVerified,
  type CustomerStatus,
} from '~domain/customers/customer'
import {
  decideStatusChange,
  type CustomerStatusErrorCode,
} from '~domain/customers/status-change'
import { isReasonCode } from '~domain/shared/reason-code'
import { isUuid } from '~domain/shared/uuid'
import { writeAudit } from '~server/audit/write'
import type { Tx } from '~server/db/client'
import { customers, kycApplications } from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'
import { recordTransition } from '~server/transitions/record'

import type { Customer } from './customers'

/** Who or what makes a change to a customer. A worker is `{ type: 'system' }`. */
export interface CustomerActor {
  type: AuditActorType
  id?: string
}

/** There is no customer with this id, or the id is not a UUID. */
export class CustomerNotFoundError extends Error {
  override name = 'CustomerNotFoundError'

  constructor(readonly customerId: string) {
    super(`There is no customer ${customerId}`)
  }
}

/**
 * The status change is one the rules refuse, such as reopening a
 * closed account. `code` is stable, and a route answers with it.
 */
export class CustomerStatusChangeError extends Error {
  override name = 'CustomerStatusChangeError'

  constructor(
    readonly code: CustomerStatusErrorCode,
    readonly from: CustomerStatus,
    readonly to: CustomerStatus,
    message: string
  ) {
    super(message)
  }
}

/**
 * What set a change in motion, for its audit row, when the caller does
 * not say: background work for the platform itself, a request to the
 * API for a person.
 */
const triggerFor = (actor: CustomerActor): AuditTrigger =>
  actor.type === 'system' ? 'system' : 'api'

/**
 * Refuses an id no customer can have before it reaches the database.
 * Postgres answers a text that is not a UUID with an error, and that
 * would abort the caller's transaction and become a 500.
 */
function assertCustomerId(customerId: string) {
  if (!isUuid(customerId)) throw new CustomerNotFoundError(customerId)
}

/**
 * The customer, locked until the transaction ends. Nothing goes out meanwhile.
 *
 * The row is taken as everybody takes it (lockCustomerMoney), so a freeze
 * does not wait for a row of another table that only points at the customer.
 * A change of kind is the exception: other tables point at the kind, and
 * nobody may write such a row meanwhile.
 */
export async function lockCustomer(
  tx: Tx,
  customerId: string,
  { changesKind = false } = {}
): Promise<Customer> {
  assertCustomerId(customerId)
  const [customer] = await tx
    .select()
    .from(customers)
    .where(eq(customers.id, customerId))
    .for(changesKind ? 'update' : 'no key update')
  if (!customer) throw new CustomerNotFoundError(customerId)
  return customer
}

export interface VerifyCustomerInput {
  customerId: string
  actor: CustomerActor
  /** When the identity checks passed. Now, unless given. */
  at?: Date
  requestId?: string
  /** Defaults to `system` for a system actor and to `api` for a person. */
  trigger?: AuditTrigger
}

/**
 * Records that a customer's identity checks have passed. From then on
 * the customer can move money, as far as the rest of the eligibility
 * rules allow.
 *
 * It happens once. A customer who is already verified keeps the time
 * of the first verification, and a second call writes nothing: no
 * change and no audit row. So a handler that runs again, or the seed
 * run again, is safe.
 *
 * The change and its audit row are written together, in the caller's
 * transaction. Two calls at the same moment make one verification: the
 * second waits for the first and then finds the customer verified.
 */
export async function verifyCustomer(
  tx: Tx,
  input: VerifyCustomerInput
): Promise<Customer> {
  const { customerId, actor } = input
  assertCustomerId(customerId)
  const at = input.at ?? new Date()

  // The condition is in the statement itself, so the row lock decides
  // between two callers and only one of them sets the time
  const [verified] = await tx
    .update(customers)
    .set({ verifiedAt: at })
    .where(and(eq(customers.id, customerId), isNull(customers.verifiedAt)))
    .returning()

  if (!verified) {
    // Already verified, or no such customer
    const [existing] = await tx
      .select()
      .from(customers)
      .where(eq(customers.id, customerId))
    if (!existing) throw new CustomerNotFoundError(customerId)
    return existing
  }

  await writeAudit(tx, {
    actor,
    action: 'customers.customer.verified',
    // The row's own id: the caller's may be in capitals
    entity: { type: 'customer', id: verified.id },
    severity: 'medium',
    trigger: input.trigger ?? triggerFor(actor),
    requestId: input.requestId,
    before: { verifiedAt: null },
    after: { verifiedAt: at },
  })
  return verified
}

/**
 * Makes a customer a business, for the first draft of a business
 * application, and writes the audit row with it. A customer who is a
 * business already is returned as they are.
 *
 * Only someone who has not been verified and has no identity
 * application can change: a person who wants both needs two sign-ins.
 * Anyone else is answered 409 CUSTOMER_IS_PERSON. The database holds to
 * the same through the foreign keys of the two kinds of application.
 *
 * The customer row is locked until the commit, whichever way it goes.
 */
export async function becomeBusiness(
  tx: Tx,
  input: { customerId: string; actor: CustomerActor; requestId?: string }
): Promise<Customer> {
  const current = await lockCustomer(tx, input.customerId, {
    changesKind: true,
  })
  if (current.kind === 'business') return current
  const [application] = await tx
    .select({ id: kycApplications.id })
    .from(kycApplications)
    .where(eq(kycApplications.customerId, current.id))
    .limit(1)
  if (isVerified(current) || application) {
    throw new ApiProblem({
      status: 409,
      code: CUSTOMER_ERROR_CODES.is_person,
      detail:
        'This account is for you as a person. A business needs an account of its own.',
    })
  }
  const [changed] = await tx
    .update(customers)
    .set({ kind: 'business' })
    .where(eq(customers.id, current.id))
    .returning()
  await writeAudit(tx, {
    actor: input.actor,
    action: 'customers.customer.kind_changed',
    entity: { type: 'customer', id: current.id },
    severity: 'medium',
    trigger: triggerFor(input.actor),
    requestId: input.requestId,
    before: { kind: current.kind },
    after: { kind: changed.kind },
  })
  return changed
}

export interface SetCustomerStatusInput {
  customerId: string
  status: CustomerStatus
  actor: CustomerActor
  /**
   * Why, as a stable code in upper snake case, such as SCREENING_HIT.
   * It goes in the audit row and the transitions log. Never a sentence.
   */
  reason?: string
  requestId?: string
  /** Defaults to `system` for a system actor and to `api` for a person. */
  trigger?: AuditTrigger
  /** The request this carries out, when a second person approved it. */
  approved?: ApprovedRequest
}

/**
 * Changes the status of a customer: restricts an account, lifts a
 * restriction, or closes it. The rules are in
 * src/domain/customers/status-change.ts.
 *
 * It changes the row and nothing around it. To freeze an account, or to
 * let one go on, call freezeAccount or unfreezeAccount (freeze.ts): they
 * also end the sessions and stop what is at the broker.
 *
 * - A closed account stays closed. Asking to reopen or restrict one
 *   throws CustomerStatusChangeError with the code CUSTOMER_CLOSED.
 * - Asking for the status the customer already has changes nothing and
 *   writes nothing, so the same call can be made again.
 * - A restriction counts one more freeze on the row. What was asked for
 *   before it is told apart by that count for good (standing.ts).
 * - The change, its audit row with the status before and after, and
 *   its row in the transitions log are written together in the
 *   caller's transaction.
 *
 * The customer row is locked first. A write that has already passed
 * requireCapability holds the row until it commits, so a
 * restriction waits for that write and applies from the next one on.
 */
export async function setCustomerStatus(
  tx: Tx,
  input: SetCustomerStatusInput
): Promise<Customer> {
  const { customerId, status, actor } = input
  if (input.reason !== undefined && !isReasonCode(input.reason)) {
    throw new RangeError(
      'A reason is a code in upper snake case, such as SCREENING_HIT'
    )
  }

  const current = await lockCustomer(tx, customerId)
  const decision = decideStatusChange({ from: current.status, to: status })
  if (!decision.allowed) {
    throw new CustomerStatusChangeError(
      decision.code,
      current.status,
      status,
      decision.reason
    )
  }
  if (!decision.changed) return current

  const [changed] = await tx
    .update(customers)
    .set({
      status,
      ...(status === 'restricted' && {
        freezes: sql`${customers.freezes} + 1`,
      }),
    })
    .where(eq(customers.id, current.id))
    .returning()

  await writeAudit(tx, {
    actor,
    action: 'customers.customer.status_changed',
    // The row's own id: the caller's may be in capitals, and the log
    // and the timeline are read by the id as it is stored
    entity: { type: 'customer', id: current.id },
    // Somebody may be in the account, or the money may leave it again
    severity: status === 'closed' ? 'high' : 'critical',
    trigger: input.trigger ?? triggerFor(actor),
    requestId: input.requestId,
    before: { status: current.status },
    after: { status, reason: input.reason ?? null, ...input.approved },
  })
  await recordTransition(tx, {
    aggregateType: CUSTOMER_AGGREGATE_TYPE,
    aggregateId: current.id,
    from: current.status,
    to: status,
    reason: input.reason ?? null,
    detail: { ...input.approved },
    actor,
    requestId: input.requestId,
  })
  return changed
}
