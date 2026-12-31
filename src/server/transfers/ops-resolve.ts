import 'server-only'

import { eq } from 'drizzle-orm'

import { exitDecides } from '~domain/approvals/policy'
import type { ApprovedRequest } from '~domain/approvals/request'
import { wasFrozenSince } from '~domain/customers/freeze'
import {
  exitEffectOf,
  noteFitsEffect,
  noteFitsPark,
  sendsPayoutOn,
  TRANSFER_OPS_ERROR_CODES,
  TRANSFER_PROVIDER_NOT_CONFIRMED_MESSAGE,
  TRANSFER_RESOLVE_ERROR_CODES,
  transferExitAnswer,
  type TransferActionAnswer,
  type TransferExit,
  type TransferResolveNote,
} from '~domain/transfers/ops-gate'
import { TRANSFER_ERROR_CODES } from '~domain/transfers/transfer'
import { API_ERROR_CODES } from '~lib/api/problem'
import { secondPersonForAction } from '~server/approvals/alone'
import { fileApproval } from '~server/approvals/store'
import type { AuthAdapter } from '~server/auth/adapter'
import { accessOf } from '~server/authz/roles'
import { holdStanding } from '~server/customers/standing'
import type { Tx } from '~server/db/client'
import { customers, transfers } from '~server/db/schema'
import { journeyCheckOf, otherTourProblem } from '~server/demo/journeys'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'
import { InsufficientFundsError } from '~server/ledger/errors'

import { parkProviderMayHave } from './hand-over'
import { lockTransfer, unparkTransfer, type Transfer } from './moves'
import {
  opsTransferOr404,
  opsTransferView,
  type OpsTransferBody,
  type OpsTransferViewer,
} from './ops-read'

/**
 * A person resolving a parked transfer from the ops console. The moves
 * are unparkTransfer's: this file only puts the checks of a request in
 * front of it, in the order they matter.
 */

export interface ResolveRequest {
  transferId: string
  to: TransferExit
  note: TransferResolveNote
  /** The page said that this only asks (secondPersonForAction). */
  onlyAsk?: boolean
  expectedVersion: number
  viewer: OpsTransferViewer
  auth: AuthAdapter
  now: Date
  requestId: string
}

/** The refusal the API sends for a way out the gate does not allow. */
function refusalOf(answer: Exclude<TransferActionAnswer, { allowed: true }>) {
  switch (answer.reason) {
    case 'TRANSFER_NOT_PARKED':
      return new ApiProblem({
        status: 409,
        code: TRANSFER_OPS_ERROR_CODES.not_parked,
        detail: answer.message,
      })
    case 'TRANSFER_EXIT_NOT_ALLOWED':
      return new ApiProblem({
        status: 409,
        code: TRANSFER_OPS_ERROR_CODES.exit_not_allowed,
        detail: answer.message,
      })
    case 'TRANSFER_NOT_HANDED_OVER':
      return new ApiProblem({
        status: 409,
        code: TRANSFER_OPS_ERROR_CODES.not_handed_over,
        detail: answer.message,
      })
    case 'TRANSFER_OWN_CUSTOMER':
      return new ApiProblem({
        status: 403,
        code: TRANSFER_OPS_ERROR_CODES.own_customer,
        detail: answer.message,
      })
    case 'TRANSFER_RESOLVE_NOT_PERMITTED':
      return new ApiProblem({
        status: 403,
        code: API_ERROR_CODES.forbidden,
        detail: 'Your role does not allow this.',
      })
    case 'DEMO_OTHER_TOUR':
      return otherTourProblem(answer.message)
  }
}

/** What a person wants done with a parked transfer. */
interface Resolution {
  to: TransferExit
  note: TransferResolveNote
}

/**
 * Every check of a way out, on a transfer the caller has locked:
 *
 * 1. A transfer of the person's own customer account is 404, before
 *    anything else is said about it.
 * 2. Compare the version the person looked at. An old copy is 409
 *    STALE_RECORD: reloading shows them what changed.
 * 3. Ask the gate, with the person's roles read again in this
 *    transaction: the permission was checked before it began, and a
 *    role taken away since is seen here. It reads what the latest park
 *    recorded, so a payout the provider never received is not settled.
 * 4. Check that the note fits the way out. A note that does not is a
 *    request that is not valid, 422. Failing a payout the provider may
 *    have taken takes the provider's word that it did not: any other
 *    note is 409 TRANSFER_PROVIDER_NOT_CONFIRMED.
 */
export async function checkTransferResolve(
  tx: Tx,
  input: Resolution & {
    transfer: Transfer
    expectedVersion: number
    viewer: Pick<OpsTransferViewer, 'id' | 'journey'>
  }
): Promise<{
  providerMayHave: boolean | null
  customerUserId: string
  viewer: OpsTransferViewer
}> {
  const { transfer } = input
  // First of all: a transfer of the person's own account does not exist
  // to them, as in the read
  const [customer] = await tx
    .select({ userId: customers.userId })
    .from(customers)
    .where(eq(customers.id, transfer.customerId))
  if (customer.userId === input.viewer.id) opsTransferOr404(null)

  assertFresh(transfer.version, input.expectedVersion)
  const { permissions } = await accessOf(tx, input.viewer.id)
  const viewer = {
    id: input.viewer.id,
    permissions,
    journey: input.viewer.journey,
  }
  const providerMayHave = await parkProviderMayHave(tx, transfer)
  const answer = transferExitAnswer(
    {
      transfer,
      providerMayHave,
      permissions,
      actorId: viewer.id,
      customerUserId: customer.userId,
      journey: await journeyCheckOf(tx, viewer.journey, {
        type: 'transfer',
        id: transfer.id,
      }),
    },
    input.to
  )
  if (!answer.allowed) throw refusalOf(answer)

  // Allowed means parked, with a state it was parked from
  const effect = exitEffectOf(transfer.parkedFrom!, input.to)
  if (!noteFitsEffect(input.note, effect)) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: 'The request is not valid.',
      errors: [
        { path: 'note', message: 'This note does not fit this way out.' },
      ],
    })
  }
  if (!noteFitsPark(input.note, effect, { providerMayHave })) {
    throw new ApiProblem({
      status: 409,
      code: TRANSFER_RESOLVE_ERROR_CODES.provider_not_confirmed,
      detail: TRANSFER_PROVIDER_NOT_CONFIRMED_MESSAGE,
    })
  }
  return { providerMayHave, customerUserId: customer.userId, viewer }
}

/**
 * Moves a transfer that passed checkTransferResolve, with
 * unparkTransfer: the state, the transitions log, the journals, the
 * audit row at high severity and, for a way back to a hand-over, the
 * event that runs it again, all in this transaction. A journal the
 * ledger refuses, such as a return the customer can no longer cover, is
 * 409 INSUFFICIENT_FUNDS, and nothing is written.
 */
export async function executeTransferResolve(
  tx: Tx,
  input: Resolution & {
    transfer: Transfer
    actorId: string
    now: Date
    requestId: string
    approved?: ApprovedRequest
  }
): Promise<void> {
  try {
    await unparkTransfer(tx, input.transfer, {
      to: input.to,
      actor: { type: 'operator', id: input.actorId },
      reason: input.note,
      detail: { note: input.note },
      requestId: input.requestId,
      now: input.now,
      approved: input.approved,
    })
  } catch (error) {
    if (error instanceof InsufficientFundsError) {
      throw new ApiProblem({
        status: 409,
        code: TRANSFER_ERROR_CODES.insufficient_funds,
        detail:
          'The customer no longer has the money this would take back. Nothing was changed.',
      })
    }
    throw error
  }
}

/**
 * Resolves a parked transfer as the route takes it, in the route's
 * transaction: lock the row, so two people resolve one after the other,
 * check (checkTransferResolve), and move it (executeTransferResolve).
 * One that needs a second person is filed as a request instead, and the
 * transfer stays parked.
 *
 * The customer is held from before that question to the end. So a freeze has
 * either counted when it is asked, or comes after all of this and stops the
 * payout again.
 *
 * The caller starts the background work once this returns.
 */
export async function resolveTransferRequest(
  tx: Tx,
  input: ResolveRequest
): Promise<{ asked: boolean; body: OpsTransferBody }> {
  const transfer = opsTransferOr404(await lockTransfer(tx, input.transferId))
  const { providerMayHave, customerUserId, viewer } =
    await checkTransferResolve(tx, {
      ...input,
      transfer,
    })
  const { freezes } = await holdStanding(tx, transfer.customerId)
  const parked = {
    ...transfer,
    // Allowed means parked, with a state it was parked from
    parkedFrom: transfer.parkedFrom!,
    frozenSince: wasFrozenSince(transfer, { freezes }),
  }
  const second =
    input.onlyAsk || exitDecides(parked, input.to)
      ? await secondPersonForAction(tx, {
          actorId: viewer.id,
          record: transfer,
          transferId: transfer.id,
          journey: viewer.journey,
          onlyAsk: input.onlyAsk,
        })
      : null
  if (second?.needed) {
    await fileApproval(tx, {
      ask: {
        action: 'transfer.resolve',
        payload: {
          to: input.to,
          note: input.note,
          kind: transfer.kind,
          parkedFrom: parked.parkedFrom,
          reason: transfer.failureReason,
          providerMayHave,
          ...(sendsPayoutOn(transfer.kind, input.to) && {
            freezes: { before: transfer.customerFreezes, after: freezes },
          }),
          ...second.addedUp,
        },
      },
      subject: {
        id: transfer.id,
        version: transfer.version,
        aboutUserId: customerUserId,
        money: transfer,
      },
      requestedBy: viewer.id,
      now: input.now,
      requestId: input.requestId,
    })
    return {
      asked: true,
      body: await opsTransferView(tx, { ...input, transfer, viewer }),
    }
  }
  await executeTransferResolve(tx, { ...input, transfer, actorId: viewer.id })

  // Read back, with every change of this transaction in it
  const [moved] = await tx
    .select()
    .from(transfers)
    .where(eq(transfers.id, transfer.id))
  return {
    asked: false,
    body: await opsTransferView(tx, { ...input, transfer: moved, viewer }),
  }
}
