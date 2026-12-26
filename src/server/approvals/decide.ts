import 'server-only'

import { eq } from 'drizzle-orm'

import type { Permission } from '~domain/authz/permissions'
import {
  approvalGate,
  type ApprovalActionGate,
  type ApprovalDecision,
} from '~domain/approvals/gate'
import {
  APPROVAL_ERROR_CODES,
  APPROVAL_SUBJECTS,
  type ApprovedRequest,
} from '~domain/approvals/request'
import { HOLD_DECIDE_PERMISSION } from '~domain/compliance/gate'
import { LEVEL_CHANGE_PERMISSION } from '~domain/limits/level-gate'
import { CUSTOMER_UNFREEZE_PERMISSION } from '~domain/customers/ops-gate'
import { SECOND_FACTOR_REMOVE_PERMISSION } from '~domain/recovery/second-factor-gate'
import { TRANSFER_RESOLVE_PERMISSION } from '~domain/transfers/ops-gate'
import { TRAVEL_RULE_DECIDE_PERMISSION } from '~domain/travel-rule/ops-gate'
import { API_ERROR_CODES } from '~lib/api/problem'
import type { AuthAdapter } from '~server/auth/adapter'
import {
  checkRoleChange,
  executeRoleChange,
  ROLE_CHANGE_PERMISSION,
} from '~server/authz/role-change'
import { accessOf, lockRoleChanges } from '~server/authz/roles'
import { checkHoldDecision, executeHoldDecision } from '~server/compliance/ops'
import { lockHold } from '~server/compliance/holds'
import {
  checkCustomerAction,
  executeUnfreeze,
  lockOpsCustomer,
} from '~server/customers/ops-freeze'
import { lockCustomerMoney } from '~server/customers/customers'
import type { Executor, Tx } from '~server/db/client'
import { approvalRequests, screeningHolds } from '~server/db/schema'
import {
  journeyCheckOf,
  otherTourProblem,
  type JourneyCaller,
} from '~server/demo/journeys'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'
import {
  checkLevelChange,
  executeLevelChange,
  lockLevel,
} from '~server/limits/level'
import {
  checkSecondFactorRemoval,
  executeSecondFactorRemoval,
} from '~server/recovery/ops-second-factor'
import { lockTransfer } from '~server/transfers/moves'
import {
  checkTransferResolve,
  executeTransferResolve,
} from '~server/transfers/ops-resolve'
import {
  checkTravelRuleDecision,
  executeTravelRuleDecision,
  lockTravelRule,
} from '~server/travel-rule/ops'

import {
  askOf,
  closeApproval,
  isSubjectUnchanged,
  lockApproval,
  type ApprovalRow,
} from './store'

/**
 * A second person's answer to a request. Approving runs the action in
 * the same transaction, through the same checks and the same functions
 * as an action nobody had to approve.
 */

/** The person who answers. */
export interface ApprovalViewer {
  id: string
  permissions: readonly Permission[]
  /** In demo mode, the journey of the caller's browser. */
  journey?: JourneyCaller | null
}

export const approvalNotFound = () =>
  new ApiProblem({
    status: 404,
    code: API_ERROR_CODES.not_found,
    detail: 'There is no approval request with this id.',
  })

/** Whether the request is about the money of this person. */
export const isAboutOwnMoney = (row: ApprovalRow, userId: string): boolean =>
  row.customerId !== null && row.aboutUserId === userId

/** What this person may do with a request now. */
export async function approvalActions(
  db: Executor,
  row: ApprovalRow,
  viewer: ApprovalViewer,
  now: Date
): Promise<ApprovalActionGate> {
  return approvalGate({
    request: row,
    subjectUnchanged:
      row.state !== 'pending' || (await isSubjectUnchanged(db, row.id)),
    permissions: viewer.permissions,
    actorId: viewer.id,
    now,
    journey: await journeyOf(db, row, viewer.journey),
  })
}

/** In demo mode, the tour of the record. A role and a level belong to none. */
async function journeyOf(
  db: Executor,
  row: ApprovalRow,
  caller: JourneyCaller | null | undefined
) {
  if (!caller || row.action === 'role.grant' || row.action === 'level.raise') {
    return undefined
  }
  if (row.action !== 'hold.release') {
    // The record of a send goes by its transfer
    const type =
      APPROVAL_SUBJECTS[row.action] === 'customer' ? 'customer' : 'transfer'
    return journeyCheckOf(db, caller, { type, id: row.subjectId })
  }
  const [hold] = await db
    .select({ type: screeningHolds.subjectType, id: screeningHolds.subjectId })
    .from(screeningHolds)
    .where(eq(screeningHolds.id, row.subjectId))
  return journeyCheckOf(db, caller, hold)
}

interface Decide {
  approvalId: string
  expectedVersion: number
  viewer: ApprovalViewer
  auth: AuthAdapter
  now: Date
  requestId: string
}

/** Checks the answer of a person on a request the caller has locked. */
async function assertMayDecide(
  tx: Tx,
  row: ApprovalRow | null,
  decision: ApprovalDecision,
  input: Decide
): Promise<{ row: ApprovalRow; viewer: ApprovalViewer }> {
  // A request about the person's own money does not exist to them
  if (!row || isAboutOwnMoney(row, input.viewer.id)) throw approvalNotFound()
  assertFresh(row.version, input.expectedVersion)
  // Their roles once more, now that it is this request's turn
  const { permissions } = await accessOf(tx, input.viewer.id)
  const viewer = { ...input.viewer, permissions }
  const answer = (await approvalActions(tx, row, viewer, input.now))[decision]
  if (answer.allowed) return { row, viewer }
  switch (answer.reason) {
    case 'DEMO_OTHER_TOUR':
      throw otherTourProblem(answer.message)
    case 'APPROVAL_DECIDE_NOT_PERMITTED':
      throw new ApiProblem({
        status: 403,
        code: API_ERROR_CODES.forbidden,
        detail: 'Your role does not allow this.',
      })
    case 'APPROVAL_OWN_REQUEST':
    case 'APPROVAL_OWN_ACCOUNT':
      throw new ApiProblem({
        status: 403,
        code: answer.reason,
        detail: answer.message,
      })
    default:
      throw new ApiProblem({
        status: 409,
        code: answer.reason,
        detail: answer.message,
      })
  }
}

/** An action whose record is locked: its checks, and its execution. */
interface LockedAction {
  /** What the person who asked needs, still. */
  permission: Permission
  /** Every check of the action, for the person who asked. */
  check(): Promise<unknown>
  execute(by: { actorId: string; approved: ApprovedRequest }): Promise<unknown>
}

/** Locks the record of a request, and hands back what to do with it. */
async function lockAction(
  tx: Tx,
  row: ApprovalRow,
  input: Decide
): Promise<LockedAction> {
  const ask = askOf(row)
  const { now, requestId, auth } = input
  // The person who asked, in the browser of the one who approves: in the
  // demo both are the same visitor
  const viewer = { id: row.requestedBy, journey: input.viewer.journey }
  const expectedVersion = row.subjectVersion ?? 0
  switch (ask.action) {
    case 'hold.release': {
      const hold = await lockHold(tx, row.subjectId)
      if (!hold) throw approvalNotFound()
      const action = 'release'
      return {
        permission: HOLD_DECIDE_PERMISSION,
        check: () =>
          checkHoldDecision(tx, { hold, action, expectedVersion, viewer }),
        execute: (by) =>
          executeHoldDecision(tx, {
            hold,
            action,
            note: ask.payload.note ?? null,
            at: now,
            requestId,
            ...by,
          }),
      }
    }
    case 'transfer.resolve': {
      const transfer = await lockTransfer(tx, row.subjectId)
      if (!transfer) throw approvalNotFound()
      const { to, note } = ask.payload
      return {
        permission: TRANSFER_RESOLVE_PERMISSION,
        check: () =>
          checkTransferResolve(tx, {
            transfer,
            to,
            note,
            expectedVersion,
            viewer,
          }),
        execute: (by) =>
          executeTransferResolve(tx, {
            transfer,
            to,
            note,
            now,
            requestId,
            ...by,
          }),
      }
    }
    case 'travel_rule.approve': {
      const locked = await lockTravelRule(tx, row.subjectId)
      const decision = { action: 'approve', note: ask.payload.note } as const
      return {
        permission: TRAVEL_RULE_DECIDE_PERMISSION,
        check: () =>
          checkTravelRuleDecision(tx, {
            ...locked,
            decision,
            expectedVersion,
            viewer,
          }),
        execute: (by) =>
          executeTravelRuleDecision(tx, {
            ...locked,
            decision,
            now,
            requestId,
            ...by,
          }),
      }
    }
    case 'role.grant': {
      await lockRoleChanges(tx)
      const change = { targetId: row.subjectId, roles: ask.payload.after }
      return {
        permission: ROLE_CHANGE_PERMISSION,
        check: () =>
          checkRoleChange(tx, { ...change, actorId: row.requestedBy, auth }),
        execute: (by) => executeRoleChange(tx, { ...change, requestId, ...by }),
      }
    }
    case 'level.raise': {
      const subject = await lockLevel(tx, row.subjectId)
      const change = { subject, to: ask.payload.after, note: ask.payload.note }
      return {
        permission: LEVEL_CHANGE_PERMISSION,
        check: () =>
          checkLevelChange(tx, { ...change, expectedVersion, viewer, now }),
        execute: (by) =>
          executeLevelChange(tx, { ...change, now, requestId, ...by }),
      }
    }
    case 'customer.unfreeze': {
      const customer = await lockOpsCustomer(tx, row.subjectId)
      const { reason } = ask.payload
      return {
        permission: CUSTOMER_UNFREEZE_PERMISSION,
        check: () =>
          checkCustomerAction(tx, {
            customer,
            action: 'unfreeze',
            expectedVersion,
            viewer,
          }),
        execute: (by) =>
          executeUnfreeze(tx, { customer, reason, auth, requestId, ...by }),
      }
    }
    case 'second_factor.remove': {
      const customer = await lockOpsCustomer(tx, row.subjectId)
      const { checked } = ask.payload
      return {
        permission: SECOND_FACTOR_REMOVE_PERMISSION,
        check: () =>
          checkSecondFactorRemoval(tx, {
            customer,
            expectedVersion,
            viewer,
            auth,
          }),
        execute: (by) =>
          executeSecondFactorRemoval(tx, {
            customer,
            checked,
            auth,
            now,
            requestId,
            ...by,
          }),
      }
    }
  }
}

/**
 * Approves a request and does what it asks for, in one transaction:
 *
 * 1. Read the request to find its record. Lock the record, its customer and
 *    then the request, the order of every write (store.ts).
 * 2. Check the person who approves, and that the record is still what
 *    was asked about (approvalGate).
 * 3. Run the action's own checks again for the person who asked, with
 *    the roles they hold now. One who lost the role stops it.
 * 4. Do it, with the person who approves as the actor, and close the
 *    request.
 *
 * If any step fails, nothing is kept and the request still waits. The
 * caller starts the background work once this returns.
 */
export async function approveRequest(
  tx: Tx,
  input: Decide
): Promise<{ row: ApprovalRow; viewer: ApprovalViewer }> {
  const [found] = await tx
    .select()
    .from(approvalRequests)
    .where(eq(approvalRequests.id, input.approvalId))
  if (!found || isAboutOwnMoney(found, input.viewer.id)) {
    throw approvalNotFound()
  }
  const action = await lockAction(tx, found, input)
  // No freeze comes between the checks below and the action
  if (found.customerId !== null) await lockCustomerMoney(tx, found.customerId)
  const { row, viewer } = await assertMayDecide(
    tx,
    await lockApproval(tx, found.id),
    'approve',
    input
  )

  const requester = await accessOf(tx, row.requestedBy)
  if (!requester.permissions.includes(action.permission)) {
    throw new ApiProblem({
      status: 409,
      code: APPROVAL_ERROR_CODES.requester_not_permitted,
      detail:
        'The person who asked no longer has the role for this. Decline it, and let someone who does ask again.',
    })
  }
  await action.check()
  await action.execute({
    actorId: viewer.id,
    approved: { approvalId: row.id, requestedBy: row.requestedBy },
  })
  const closed = await closeApproval(tx, row, {
    to: 'approved',
    by: viewer.id,
    now: input.now,
    requestId: input.requestId,
  })
  return { row: closed, viewer }
}

/**
 * Closes a request without doing what it asks for: a decline, or a
 * withdrawal by the person who asked. It takes the lock of the request
 * only, and nothing of the record.
 */
export async function declineRequest(
  tx: Tx,
  input: Decide
): Promise<{ row: ApprovalRow; viewer: ApprovalViewer }> {
  const { row, viewer } = await assertMayDecide(
    tx,
    await lockApproval(tx, input.approvalId),
    'decline',
    input
  )
  const closed = await closeApproval(tx, row, {
    to: viewer.id === row.requestedBy ? 'withdrawn' : 'declined',
    by: viewer.id,
    now: input.now,
    requestId: input.requestId,
  })
  return { row: closed, viewer }
}
