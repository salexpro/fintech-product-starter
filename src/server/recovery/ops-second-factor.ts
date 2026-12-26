import 'server-only'

import type { ApprovedRequest } from '~domain/approvals/request'
import { CUSTOMER_AGGREGATE_TYPE } from '~domain/customers/customer'
import { DEMO_PERSON_FIXED_COPY } from '~domain/demo/person-fixed'
import type { IdentityRecheck } from '~domain/recovery/second-factor'
import {
  secondFactorGate,
  type SecondFactorGate,
} from '~domain/recovery/second-factor-gate'
import { API_ERROR_CODES } from '~lib/api/problem'
import { fileApproval, type ApprovalRow } from '~server/approvals/store'
import type { AuthAdapter } from '~server/auth/adapter'
import { accessOf } from '~server/authz/roles'
import type { Customer } from '~server/customers/customers'
import {
  customerNotFound,
  lockOpsCustomer,
  type CustomerViewer,
} from '~server/customers/ops-freeze'
import type { Executor, Tx } from '~server/db/client'
import { journeyCheckOf, otherTourProblem } from '~server/demo/journeys'
import { isSharedByVisitors } from '~server/demo/persona-guard'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'

import { requireRecovery } from './problems'
import { endSessionsOf, lockPerson, recordRecovery } from './record'

/**
 * Staff taking the second factor of a customer away, for somebody who has
 * neither the phone nor a backup code.
 *
 * It is the one way in that needs nothing from the customer but a story, so
 * it takes the most: an admin who says how they know that it is the
 * customer, and somebody else who agrees. What is left is the password, so
 * two members of staff who mean harm do not get in either.
 */

/** What this person may do about it now, for the page and the server. */
export async function secondFactorActions(
  db: Executor,
  input: {
    customer: Customer
    hasSecondFactor: boolean
    viewer: CustomerViewer
  }
): Promise<SecondFactorGate> {
  const { customer, viewer } = input
  return secondFactorGate({
    customer,
    hasSecondFactor: input.hasSecondFactor,
    permissions: viewer.permissions,
    actorId: viewer.id,
    customerUserId: customer.userId,
    // Both only in demo mode, where a caller has a journey
    sharedPerson:
      viewer.journey && isSharedByVisitors(customer.userId)
        ? DEMO_PERSON_FIXED_COPY.signIn
        : undefined,
    journey: await journeyCheckOf(db, viewer.journey, {
      type: CUSTOMER_AGGREGATE_TYPE,
      id: customer.id,
    }),
  })
}

/** Every check of it, for a customer the caller has locked. */
export async function checkSecondFactorRemoval(
  tx: Tx,
  input: {
    customer: Customer
    expectedVersion: number
    viewer: Pick<CustomerViewer, 'id' | 'journey'>
    auth: AuthAdapter
  }
): Promise<void> {
  const { customer, viewer, auth } = input
  if (customer.userId === viewer.id) throw customerNotFound()
  assertFresh(customer.version, input.expectedVersion)
  const { permissions } = await accessOf(tx, viewer.id)
  const user = await auth.users.find(tx, customer.userId)
  const { remove } = await secondFactorActions(tx, {
    customer,
    hasSecondFactor: user?.twoFactorEnabled ?? false,
    viewer: { ...viewer, permissions },
  })
  if (remove.allowed) return
  const { reason, message } = remove
  switch (reason) {
    case 'DEMO_OTHER_TOUR':
      throw otherTourProblem(message)
    case 'SECOND_FACTOR_REMOVE_NOT_PERMITTED':
      throw new ApiProblem({
        status: 403,
        code: API_ERROR_CODES.forbidden,
        detail: 'Your role does not allow this.',
      })
    case 'CUSTOMER_OWN_RECORD':
    case 'DEMO_PERSON_FIXED':
      throw new ApiProblem({ status: 403, code: reason, detail: message })
    case 'CUSTOMER_CLOSED':
    case 'NO_SECOND_FACTOR':
      throw new ApiProblem({ status: 409, code: reason, detail: message })
  }
}

/** Asks for it. Nothing changes until somebody else approves. */
export async function askToRemoveSecondFactor(
  tx: Tx,
  input: {
    customerId: string
    expectedVersion: number
    checked: IdentityRecheck
    viewer: CustomerViewer
    auth: AuthAdapter
    now: Date
    requestId: string
  }
): Promise<{ customer: Customer; approval: ApprovalRow }> {
  requireRecovery(input.auth)
  const customer = await lockOpsCustomer(tx, input.customerId)
  await checkSecondFactorRemoval(tx, { ...input, customer })
  const approval = await fileApproval(tx, {
    ask: {
      action: 'second_factor.remove',
      payload: { checked: input.checked },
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

/** Does it, once a second person approved (src/server/approvals/decide.ts). */
export async function executeSecondFactorRemoval(
  tx: Tx,
  input: {
    customer: Customer
    checked: IdentityRecheck
    actorId: string
    approved: ApprovedRequest
    auth: AuthAdapter
    now: Date
    requestId: string
  }
): Promise<void> {
  const { auth, now, requestId, actorId, approved, checked } = input
  const { userId } = input.customer
  const recovery = requireRecovery(auth)
  await lockPerson(tx, recovery, userId)
  const user = await auth.users.find(tx, userId)
  if (!user) throw customerNotFound()
  const { passkeys } = await recovery.authenticator.remove(tx, userId, now)
  const sessionsEnded = await endSessionsOf(tx, auth, userId)
  await recordRecovery(tx, {
    kind: 'second_factor_removed',
    user,
    now,
    requestId,
    staff: { actorId, approved },
    detail: { checked, passkeys, sessionsEnded },
  })
}
