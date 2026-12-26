import 'server-only'

import type { ApprovedRequest } from '~domain/approvals/request'
import type { Permission } from '~domain/authz/permissions'
import { CUSTOMER_AGGREGATE_TYPE } from '~domain/customers/customer'
import {
  isFreezeReason,
  type FreezeReason,
  type UnfreezeReason,
} from '~domain/customers/freeze'
import {
  customerActionGate,
  type CustomerActionAnswer,
  type CustomerActionGate,
  type CustomerOpsAction,
} from '~domain/customers/ops-gate'
import {
  DEMO_PERSON_FIXED_COPY,
  FREEZABLE_PERSONA_ID,
} from '~domain/demo/person-fixed'
import { API_ERROR_CODES } from '~lib/api/problem'
import { fileApproval, type ApprovalRow } from '~server/approvals/store'
import type { AuthAdapter } from '~server/auth/adapter'
import { accessOf } from '~server/authz/roles'
import type { Executor, Tx } from '~server/db/client'
import {
  journeyCheckOf,
  otherTourProblem,
  type JourneyCaller,
} from '~server/demo/journeys'
import { isSharedByVisitors } from '~server/demo/persona-guard'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'
import { timelineOf } from '~server/transitions/record'

import { CustomerNotFoundError, lockCustomer } from './changes'
import type { Customer } from './customers'
import { freezeAccount, unfreezeAccount, type Frozen } from './freeze'

/**
 * A member of staff freezing an account from the ops console, or asking to
 * let one go on. The changes are those of freeze.ts: this file puts the
 * checks of a request in front of them, in the order they matter.
 *
 * One person freezes. Letting an account go on always takes a second one,
 * whatever SECOND_APPROVAL_FROM says, since that setting is about amounts
 * and an account has none (ADR 0026).
 */

/** The person who acts, as the gate and the reads need them. */
export interface CustomerViewer {
  id: string
  permissions: readonly Permission[]
  /** In demo mode, the journey of the caller's browser. */
  journey?: JourneyCaller | null
}

export const customerNotFound = () =>
  new ApiProblem({
    status: 404,
    code: API_ERROR_CODES.not_found,
    detail: 'There is no customer with this id.',
  })

/** The customer of a request, locked until it ends, or 404. */
export async function lockOpsCustomer(
  tx: Tx,
  customerId: string
): Promise<Customer> {
  try {
    return await lockCustomer(tx, customerId)
  } catch (error) {
    if (error instanceof CustomerNotFoundError) throw customerNotFound()
    throw error
  }
}

/** What this person may do with the account now, for the page and the server. */
export async function customerActions(
  db: Executor,
  customer: Customer,
  viewer: CustomerViewer
): Promise<CustomerActionGate> {
  return customerActionGate({
    customer,
    permissions: viewer.permissions,
    actorId: viewer.id,
    customerUserId: customer.userId,
    // Both only in demo mode, where a caller has a journey. One of the
    // shared people is there to be frozen and let go on
    sharedPerson:
      viewer.journey &&
      customer.userId !== FREEZABLE_PERSONA_ID &&
      isSharedByVisitors(customer.userId)
        ? DEMO_PERSON_FIXED_COPY.freeze
        : undefined,
    journey: await journeyCheckOf(db, viewer.journey, {
      type: CUSTOMER_AGGREGATE_TYPE,
      id: customer.id,
    }),
  })
}

/** The refusal the API sends for an action the gate does not allow. */
function refusalOf(answer: Exclude<CustomerActionAnswer, { allowed: true }>) {
  const { reason, message } = answer
  switch (reason) {
    case 'CUSTOMER_CLOSED':
    case 'CUSTOMER_FROZEN':
    case 'CUSTOMER_NOT_FROZEN':
      return new ApiProblem({ status: 409, code: reason, detail: message })
    case 'CUSTOMER_OWN_RECORD':
    case 'DEMO_PERSON_FIXED':
      return new ApiProblem({ status: 403, code: reason, detail: message })
    case 'CUSTOMER_FREEZE_NOT_PERMITTED':
    case 'CUSTOMER_UNFREEZE_NOT_PERMITTED':
      return new ApiProblem({
        status: 403,
        code: API_ERROR_CODES.forbidden,
        detail: 'Your role does not allow this.',
      })
    case 'DEMO_OTHER_TOUR':
      return otherTourProblem(message)
  }
}

/**
 * Every check of a freeze, or of letting an account go on, for a customer
 * the caller has locked:
 *
 * 1. The person's own customer record is 404, before anything else is said
 *    about it, as on the page.
 * 2. Compare the version the person looked at. An old copy is 409
 *    STALE_RECORD.
 * 3. Ask the gate, with the person's roles read again in this transaction.
 */
export async function checkCustomerAction(
  tx: Tx,
  input: {
    customer: Customer
    action: CustomerOpsAction
    expectedVersion: number
    viewer: Pick<CustomerViewer, 'id' | 'journey'>
  }
): Promise<void> {
  const { customer, action, viewer } = input
  if (customer.userId === viewer.id) throw customerNotFound()
  assertFresh(customer.version, input.expectedVersion)
  const { permissions } = await accessOf(tx, viewer.id)
  const actions = await customerActions(tx, customer, {
    ...viewer,
    permissions,
  })
  const answer = actions[action]
  if (!answer.allowed) throw refusalOf(answer)
}

interface CustomerRequest {
  customerId: string
  expectedVersion: number
  viewer: CustomerViewer
  auth: AuthAdapter
  requestId: string
}

/**
 * Freezes an account as the route takes it, in the route's transaction:
 * lock the customer, which waits for a hand-over that is under way, check,
 * and freeze (freezeAccount). The caller starts the background work once
 * this returns, so that the broker is asked at once.
 */
export async function freezeRequest(
  tx: Tx,
  input: CustomerRequest & { reason: FreezeReason }
): Promise<Frozen> {
  const customer = await lockOpsCustomer(tx, input.customerId)
  await checkCustomerAction(tx, { ...input, customer, action: 'freeze' })
  return freezeAccount(tx, {
    customerId: customer.id,
    reason: input.reason,
    actor: { type: 'operator', id: input.viewer.id },
    auth: input.auth,
    requestId: input.requestId,
  })
}

/**
 * Asks to let a frozen account go on. It changes nothing about the account:
 * it files a request, and somebody else approves it
 * (src/server/approvals/decide.ts).
 */
export async function unfreezeRequest(
  tx: Tx,
  input: CustomerRequest & { reason: UnfreezeReason; now: Date }
): Promise<{ customer: Customer; approval: ApprovalRow }> {
  const customer = await lockOpsCustomer(tx, input.customerId)
  await checkCustomerAction(tx, { ...input, customer, action: 'unfreeze' })
  const approval = await fileApproval(tx, {
    ask: {
      action: 'customer.unfreeze',
      payload: {
        reason: input.reason,
        frozenFor: await frozenFor(tx, customer),
      },
    },
    subject: {
      id: customer.id,
      version: customer.version,
      aboutUserId: customer.userId,
      money: null,
      customerId: customer.id,
    },
    requestedBy: input.viewer.id,
    now: input.now,
    requestId: input.requestId,
  })
  return { customer, approval }
}

/** Why a frozen account was frozen, or null when no person said. */
async function frozenFor(
  db: Executor,
  customer: Customer
): Promise<FreezeReason | null> {
  const moves = await timelineOf(db, CUSTOMER_AGGREGATE_TYPE, customer.id)
  const reason = moves.findLast((move) => move.toState === 'restricted')?.reason
  return isFreezeReason(reason) ? reason : null
}

/** Lets an account go on that passed checkCustomerAction, once approved. */
export async function executeUnfreeze(
  tx: Tx,
  input: {
    customer: Customer
    reason: UnfreezeReason
    actorId: string
    approved: ApprovedRequest
    auth: AuthAdapter
    requestId: string
  }
): Promise<Customer> {
  return unfreezeAccount(tx, {
    customerId: input.customer.id,
    reason: input.reason,
    actor: { type: 'operator', id: input.actorId },
    approved: input.approved,
    auth: input.auth,
    requestId: input.requestId,
  })
}
