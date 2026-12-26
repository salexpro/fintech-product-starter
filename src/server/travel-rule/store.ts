import 'server-only'

import { and, eq } from 'drizzle-orm'

import { ASSETS } from '~domain/money/assets'
import {
  OPEN_TRAVEL_RULE_STATES,
  TRAVEL_RULE_AGGREGATE,
  travelRuleMachine,
  type TravelRuleState,
} from '~domain/travel-rule/record'
import type { AuditActorType } from '~domain/audit/types'
import { legalNameOf } from '~server/customers/legal-name'
import type { Executor, Tx } from '~server/db/client'
import {
  customers,
  travelRuleParties,
  travelRuleRecords,
  type transfers,
  type withdrawalDestinations,
} from '~server/db/schema'
import { serverEnv } from '~server/env'
import { recordTransition } from '~server/transitions/record'

/**
 * The rows of a Travel Rule record. This file imports nothing of
 * src/server/transfers at run time, because the moves of a transfer
 * call it.
 *
 * Whoever changes a record holds the lock of its transfer first, and
 * then takes the record's.
 */
export type TravelRuleRecord = typeof travelRuleRecords.$inferSelect
export type TravelRuleParties = typeof travelRuleParties.$inferSelect

const DAY_MS = 24 * 60 * 60 * 1000

/** When names of something that ended at `at` may go. */
export const namesDeleteAfter = (at: Date): Date =>
  new Date(at.getTime() + serverEnv().TRAVEL_RULE_RETENTION_DAYS * DAY_MS)

export async function lockRecord(
  tx: Tx,
  transferId: string
): Promise<TravelRuleRecord | null> {
  const [row] = await tx
    .select()
    .from(travelRuleRecords)
    .where(eq(travelRuleRecords.transferId, transferId))
    .for('update')
  return row ?? null
}

/** The names of a record, or null once they were deleted. */
export async function partiesOf(
  db: Executor,
  transferId: string
): Promise<TravelRuleParties | null> {
  const [row] = await db
    .select()
    .from(travelRuleParties)
    .where(eq(travelRuleParties.transferId, transferId))
  return row ?? null
}

/** The name of a recipient who is not the customer, for screening. */
export async function otherRecipientOf(
  db: Executor,
  transfer: Pick<typeof transfers.$inferSelect, 'id' | 'destinationId'>
): Promise<string | undefined> {
  if (transfer.destinationId === null) return undefined
  const [row] = await db
    .select({ name: travelRuleParties.recipientName })
    .from(travelRuleRecords)
    .innerJoin(
      travelRuleParties,
      eq(travelRuleParties.transferId, travelRuleRecords.transferId)
    )
    .where(
      and(
        eq(travelRuleRecords.transferId, transfer.id),
        eq(travelRuleRecords.recipient, 'other')
      )
    )
  return row?.name ?? undefined
}

/** Whether the money of a send may go: its record says so. */
export async function isTravelRuleSatisfied(
  tx: Tx,
  transferId: string
): Promise<boolean> {
  return (await lockRecord(tx, transferId))?.state === 'satisfied'
}

/**
 * Writes the record of a new send, in the transaction that makes it:
 * what the customer said about the address, the thresholds in force and
 * the names. Nothing is asked or sent here.
 */
export async function openRecord(
  tx: Tx,
  transfer: typeof transfers.$inferSelect,
  destination: typeof withdrawalDestinations.$inferSelect
): Promise<void> {
  if (destination.heldBy === null || destination.recipient === null) {
    throw new Error(`Address ${destination.id} says nothing about its holder`)
  }
  const [customer] = await tx
    .select()
    .from(customers)
    .where(eq(customers.id, transfer.customerId))
  const env = serverEnv()
  const units = (whole: number) =>
    BigInt(whole) * 10n ** BigInt(ASSETS.ACUSD.scale)

  await tx.insert(travelRuleRecords).values({
    transferId: transfer.id,
    customerId: transfer.customerId,
    state: travelRuleMachine.initial,
    heldBy: destination.heldBy,
    providerId: destination.providerId,
    providerName: destination.providerName,
    recipient: destination.recipient,
    exchangeFrom: units(env.TRAVEL_RULE_EXCHANGE_FROM),
    controlFrom: units(env.TRAVEL_RULE_CONTROL_FROM),
    createdAt: transfer.createdAt,
  })
  const originatorName = await legalNameOf(tx, customer)
  await tx.insert(travelRuleParties).values({
    transferId: transfer.id,
    originatorName,
    recipientName:
      destination.recipient === 'self'
        ? originatorName
        : destination.recipientName,
  })
  await recordTransition(tx, {
    aggregateType: TRAVEL_RULE_AGGREGATE,
    aggregateId: transfer.id,
    from: null,
    to: travelRuleMachine.initial,
    actor: { type: 'system' },
  })
}

type RecordChanges = Partial<
  Omit<
    typeof travelRuleRecords.$inferInsert,
    'transferId' | 'customerId' | 'state' | 'version'
  >
>

export interface RecordMove {
  to: TravelRuleState
  /** Why, as a reason code. */
  reason?: string
  detail?: Record<string, unknown>
  changes?: RecordChanges
  actor?: { type: AuditActorType; id?: string }
  requestId?: string
}

/**
 * Moves a record to another state: the machine is asked first, and the
 * row and its entry in the transitions log are written together. Only a
 * `sent` record waits for a time, so any other move clears it.
 */
export async function moveRecord(
  tx: Tx,
  record: TravelRuleRecord,
  move: RecordMove
): Promise<TravelRuleRecord> {
  travelRuleMachine.assertTransition(record.state, move.to)
  const [moved] = await tx
    .update(travelRuleRecords)
    .set({
      ...(move.to === 'sent' ? {} : { nextAttemptAt: null }),
      ...move.changes,
      state: move.to,
    })
    .where(eq(travelRuleRecords.transferId, record.transferId))
    .returning()
  await recordTransition(tx, {
    aggregateType: TRAVEL_RULE_AGGREGATE,
    aggregateId: record.transferId,
    from: record.state,
    to: move.to,
    reason: move.reason ?? null,
    detail: move.detail,
    actor: move.actor ?? { type: 'system' },
    requestId: move.requestId,
  })
  return moved
}

/**
 * The send has ended, at `at`: a record that is still open is
 * cancelled, and the names get the day they are deleted. Called with
 * every ending move of a send (moveTransfer). A send from before the
 * records has none, and nothing happens.
 */
export async function endRecord(
  tx: Tx,
  transferId: string,
  at: Date
): Promise<void> {
  const record = await lockRecord(tx, transferId)
  if (!record) return
  if ((OPEN_TRAVEL_RULE_STATES as readonly string[]).includes(record.state)) {
    await moveRecord(tx, record, { to: 'cancelled' })
  }
  await tx
    .update(travelRuleParties)
    .set({ deleteAfter: namesDeleteAfter(at) })
    .where(eq(travelRuleParties.transferId, transferId))
}
