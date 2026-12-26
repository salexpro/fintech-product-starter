import 'server-only'

import type { AuditTrigger } from '~domain/audit/types'
import { getAsset } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import { transferCreatedEvent } from '~domain/transfers/events'
import { findFundingSource } from '~domain/transfers/funding-sources'
import { checkTransferAmount } from '~domain/transfers/limits'
import { machineFor } from '~domain/transfers/states'
import {
  RAIL_ASSETS,
  TRANSFER_AGGREGATE,
  type TransferAsset,
  type TransferKind,
  type TransferRail,
} from '~domain/transfers/transfer'
import { API_ERROR_CODES } from '~lib/api/problem'
import { writeAudit } from '~server/audit/write'
import { lockCustomerMoney } from '~server/customers/customers'
import type { Tx } from '~server/db/client'
import { freezesOf } from '~server/customers/standing'
import { requestRecordId } from '~server/db/record-id'
import { transfers } from '~server/db/schema'
import type { JourneyCaller } from '~server/demo/journeys'
import { ApiProblem } from '~server/http/problem'
import { InsufficientFundsError } from '~server/ledger/errors'
import { postNew } from '~server/ledger/post'
import { notAvailable, requireRoom } from '~server/limits/room'
import { append } from '~server/outbox/append'
import { recordTransition } from '~server/transitions/record'
import { openRecord } from '~server/travel-rule/store'

import { usableDestination, type Destination } from './destinations'
import { aboutOf, lockJournal, type MoveActor, type Transfer } from './moves'

/**
 * Creating a transfer: the row in its first state, the journal that
 * sets money aside for a withdrawal, the first entry in the transitions
 * log, an audit row and the outbox event that starts the rest. All of
 * it in the caller's transaction, so a transfer exists whole or not at
 * all.
 *
 * No provider is called here. The event's handler does that after the
 * commit (src/server/transfers/handlers.ts).
 *
 * These functions do not ask whether the customer may move money. A
 * route asks requireCapability first. Code that has no session, such
 * as a seed, decides for itself. They do ask whether there is room for it
 * (src/server/limits/room.ts), whoever calls.
 */
export interface CreateTransferContext {
  customerId: string
  /** Minor units of the asset. */
  amount: bigint
  /** Who asked. A customer through the API is `{ type: 'user', id }`. */
  actor: MoveActor
  /** What set it in motion, for the audit row. `api` unless given. */
  trigger?: AuditTrigger
  requestId?: string
  /** The reading of the caller's clock. It becomes `created_at`. */
  now: Date
  /**
   * The key of the request, kept on the transfer under the unique
   * index `transfers_idempotency_key`. The transfer's id is made from
   * it (requestRecordId). A second call with the same customer and key
   * fails on that id and writes nothing; a route answers it 409
   * IDEMPOTENCY_CONFLICT (ADR 0005, layer 3). Leave it out for a call
   * that is made once.
   */
  idempotencyKey?: string | null
  /**
   * In demo mode, the browser that asks. The limits count what came from it
   * (src/server/limits/room.ts).
   */
  journey?: JourneyCaller | null
}

export interface CreateDepositInput extends CreateTransferContext {
  /** A linked bank account, by its id. */
  fundingSourceId: string
}

/**
 * A withdrawal goes to one of two places: dollars to a linked bank
 * account, or ACUSD to an address on the customer's list.
 */
export type CreateWithdrawalInput = CreateTransferContext &
  (
    | {
        /** The linked bank account to pay out to, by its id. */
        fundingSourceId: string
        destinationId?: never
      }
    | {
        /** The address to send ACUSD to, by its id. */
        destinationId: string
        fundingSourceId?: never
      }
  )

export interface CreateTransferResult {
  transfer: Transfer
}

const invalid = (path: string, message: string) =>
  new ApiProblem({
    status: 422,
    code: API_ERROR_CODES.validation_failed,
    detail: 'The request is not valid.',
    errors: [{ path, message }],
  })

interface NewTransfer extends CreateTransferContext {
  kind: TransferKind
  rail: TransferRail
  fundingSourceId: string | null
  destinationId: string | null
}

/**
 * The row. A second row under the same customer and key has the same id
 * and fails on it: the request came before and its idempotency record
 * has gone, so the key is spent. defineRoute answers that unique
 * violation 409 IDEMPOTENCY_CONFLICT.
 */
async function insertTransfer(
  tx: Tx,
  input: NewTransfer,
  asset: TransferAsset
): Promise<Transfer> {
  const [inserted] = await tx
    .insert(transfers)
    .values({
      id: requestRecordId('transfers', input.customerId, input.idempotencyKey),
      customerId: input.customerId,
      kind: input.kind,
      rail: input.rail,
      asset,
      amount: input.amount,
      state: machineFor(input.kind).initial,
      fundingSourceId: input.fundingSourceId,
      destinationId: input.destinationId,
      idempotencyKey: input.idempotencyKey ?? null,
      customerFreezes: freezesOf(input.customerId),
      createdAt: input.now,
      updatedAt: input.now,
    })
    .returning()
  return inserted
}

async function createTransfer(
  tx: Tx,
  input: NewTransfer
): Promise<CreateTransferResult> {
  const asset = RAIL_ASSETS[input.rail]
  const { scale } = getAsset(asset)

  const amount = checkTransferAmount(input.kind, asset, input.amount)
  if (!amount.ok) throw invalid('amount', amount.message)
  // One at a time for each customer from here to the commit, so that two
  // requests never both see the room there is for one
  await lockCustomerMoney(tx, input.customerId)
  let destination: Destination | null = null
  if (input.rail === 'bank') {
    if (!input.fundingSourceId || !findFundingSource(input.fundingSourceId)) {
      throw invalid('fundingSourceId', 'Choose one of your linked accounts.')
    }
  } else {
    // On the list, not removed, and past its cool-off. Locked against
    // removal until this transaction ends.
    destination = await usableDestination(tx, {
      customerId: input.customerId,
      destinationId: input.destinationId ?? '',
      now: input.now,
    })
  }

  // In a savepoint: a refusal below leaves nothing of the transfer in
  // the caller's transaction, whatever the caller does next
  return tx.transaction(async (savepoint) => {
    const transfer = await insertTransfer(savepoint, input, asset)
    // After the row: a request that comes again under its key has to stop at
    // the row it made, and not at the room that row took
    await requireRoom(savepoint, { ...input, transfer })

    // What the customer said about the address, copied to the send
    if (destination) await openRecord(savepoint, transfer, destination)

    await recordTransition(savepoint, {
      aggregateType: TRANSFER_AGGREGATE,
      aggregateId: transfer.id,
      from: null,
      to: transfer.state,
      actor: input.actor,
      requestId: input.requestId,
    })
    await writeAudit(savepoint, {
      actor: input.actor,
      action: 'transfers.transfer.created',
      entity: { type: 'transfer', id: transfer.id },
      severity: transfer.kind === 'withdrawal' ? 'medium' : 'low',
      trigger: input.trigger ?? 'api',
      requestId: input.requestId,
      after: {
        kind: transfer.kind,
        rail: transfer.rail,
        asset,
        amount: formatDecimal(transfer.amount, scale),
        fundingSourceId: transfer.fundingSourceId,
        destinationId: transfer.destinationId,
      },
    })
    await append(
      savepoint,
      transferCreatedEvent(transfer.id, { requestId: input.requestId })
    )

    if (transfer.kind === 'withdrawal') {
      // The amount is set aside now, in the transaction of the
      // request, so it cannot be spent twice while the checks and the
      // payout run. It is the last write here, so nothing can fail
      // after it and leave money set aside for no transfer
      try {
        await postNew(savepoint, aboutOf(transfer), lockJournal(transfer))
      } catch (error) {
        if (!(error instanceof InsufficientFundsError)) throw error
        throw notAvailable(transfer.amount, asset)
      }
    }
    return { transfer }
  })
}

/**
 * A deposit from a linked bank account, in dollars. It starts as
 * `created`, and the ledger is not touched until the provider has
 * taken it.
 *
 * @throws ApiProblem 422 for an amount outside the limits of one transfer or
 * a funding source that is not one of the customer's, and 409 LIMIT_REACHED
 * for one there is no room for
 */
export function createDeposit(
  tx: Tx,
  input: CreateDepositInput
): Promise<CreateTransferResult> {
  return createTransfer(tx, {
    ...input,
    kind: 'deposit',
    rail: 'bank',
    destinationId: null,
  })
}

/**
 * A withdrawal: dollars to a linked bank account, or ACUSD to an
 * address on the customer's list. It starts as `created` with the
 * amount locked.
 *
 * @throws ApiProblem 422 and 409 LIMIT_REACHED as createDeposit, 409
 * DEPOSIT_NOT_CLEARED when a bank can still take the money back, 409
 * INSUFFICIENT_FUNDS when the customer does not have the amount available,
 * 409 DESTINATION_COOLING_OFF for an address still in its cool-off, and 409
 * DESTINATION_DETAILS_NEEDED for one that says nothing about its holder
 */
export function createWithdrawal(
  tx: Tx,
  input: CreateWithdrawalInput
): Promise<CreateTransferResult> {
  const { fundingSourceId, destinationId, ...context } = input
  return createTransfer(
    tx,
    destinationId === undefined
      ? {
          ...context,
          kind: 'withdrawal',
          rail: 'bank',
          fundingSourceId: fundingSourceId ?? null,
          destinationId: null,
        }
      : {
          ...context,
          kind: 'withdrawal',
          rail: 'chain',
          fundingSourceId: null,
          destinationId,
        }
  )
}
