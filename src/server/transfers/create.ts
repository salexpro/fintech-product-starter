import 'server-only'

import { and, eq } from 'drizzle-orm'

import type { AuditTrigger } from '~domain/audit/types'
import { IDEMPOTENCY_ERROR_CODES } from '~domain/idempotency/outcome'
import { getAsset } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import { transferCreatedEvent } from '~domain/transfers/events'
import { findFundingSource } from '~domain/transfers/funding-sources'
import { checkTransferAmount } from '~domain/transfers/limits'
import { machineFor } from '~domain/transfers/states'
import {
  RAIL_ASSETS,
  TRANSFER_AGGREGATE,
  TRANSFER_ERROR_CODES,
  type TransferAsset,
  type TransferKind,
  type TransferRail,
} from '~domain/transfers/transfer'
import { API_ERROR_CODES } from '~lib/api/problem'
import { writeAudit } from '~server/audit/write'
import type { Tx } from '~server/db/client'
import { transfers } from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'
import { InsufficientFundsError } from '~server/ledger/errors'
import { post } from '~server/ledger/post'
import { append } from '~server/outbox/append'
import { recordTransition } from '~server/transitions/record'

import { usableDestination } from './destinations'
import { lockJournal, type MoveActor, type Transfer } from './moves'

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
 * as a seed, decides for itself.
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
   * The key of the request. A second call with the same customer and
   * key makes nothing new and returns the first transfer, with
   * `replayed: true`. Leave it out for a call that is made once.
   */
  idempotencyKey?: string | null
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
  /** True when a transfer under this key was already there. */
  replayed: boolean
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
 * The row, or the one that is already there under the same key. A
 * transfer found under the key has to be the same request. Anything
 * else is the key being used twice.
 */
async function insertTransfer(
  tx: Tx,
  input: NewTransfer,
  asset: TransferAsset
): Promise<CreateTransferResult> {
  const key = input.idempotencyKey ?? null
  const [inserted] = await tx
    .insert(transfers)
    .values({
      customerId: input.customerId,
      kind: input.kind,
      rail: input.rail,
      asset,
      amount: input.amount,
      state: machineFor(input.kind).initial,
      fundingSourceId: input.fundingSourceId,
      destinationId: input.destinationId,
      idempotencyKey: key,
      createdAt: input.now,
      updatedAt: input.now,
    })
    // The one unique rule besides the id is the key of the customer
    .onConflictDoNothing()
    .returning()
  if (inserted) return { transfer: inserted, replayed: false }

  const [existing] =
    key === null
      ? []
      : await tx
          .select()
          .from(transfers)
          .where(
            and(
              eq(transfers.customerId, input.customerId),
              eq(transfers.idempotencyKey, key)
            )
          )
  if (!existing) throw new Error('The transfer could not be written')
  const same =
    existing.kind === input.kind &&
    existing.rail === input.rail &&
    existing.asset === asset &&
    existing.amount === input.amount &&
    existing.fundingSourceId === input.fundingSourceId &&
    existing.destinationId === input.destinationId
  if (!same) {
    throw new ApiProblem({
      status: 409,
      code: IDEMPOTENCY_ERROR_CODES.conflict,
      detail:
        'This idempotency key was used for a different request. Use a new key.',
    })
  }
  return { transfer: existing, replayed: true }
}

async function createTransfer(
  tx: Tx,
  input: NewTransfer
): Promise<CreateTransferResult> {
  const asset = RAIL_ASSETS[input.rail]
  const { scale } = getAsset(asset)

  const amount = checkTransferAmount(input.kind, asset, input.amount)
  if (!amount.ok) throw invalid('amount', amount.message)
  if (input.rail === 'bank') {
    if (!input.fundingSourceId || !findFundingSource(input.fundingSourceId)) {
      throw invalid('fundingSourceId', 'Choose one of your linked accounts.')
    }
  } else {
    // On the list, not removed, and past its cool-off. Locked against
    // removal until this transaction ends.
    await usableDestination(tx, {
      customerId: input.customerId,
      destinationId: input.destinationId ?? '',
      now: input.now,
    })
  }

  // In a savepoint: a refusal below leaves nothing of the transfer in
  // the caller's transaction, whatever the caller does next
  return tx.transaction(async (savepoint) => {
    const result = await insertTransfer(savepoint, input, asset)
    if (result.replayed) return result
    const { transfer } = result

    if (transfer.kind === 'withdrawal') {
      // The amount is set aside now, in the transaction of the
      // request, so it cannot be spent twice while the checks and the
      // payout run
      try {
        await post(savepoint, lockJournal(transfer))
      } catch (error) {
        if (!(error instanceof InsufficientFundsError)) throw error
        throw new ApiProblem({
          status: 409,
          code: TRANSFER_ERROR_CODES.insufficient_funds,
          detail: `You do not have ${formatDecimal(transfer.amount, scale)} ${asset} available.`,
        })
      }
    }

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
    return result
  })
}

/**
 * A deposit from a linked bank account, in dollars. It starts as
 * `created`, and the ledger is not touched until the provider has
 * taken it.
 *
 * @throws ApiProblem 422 for an amount outside the limits or a funding
 * source that is not one of the customer's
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
 * @throws ApiProblem 422 as createDeposit, 409 INSUFFICIENT_FUNDS when
 * the customer does not have the amount available, and 409
 * DESTINATION_COOLING_OFF for an address still in its cool-off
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
