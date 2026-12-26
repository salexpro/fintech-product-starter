import 'server-only'

import { and, eq, gt, inArray, sql, type SQL } from 'drizzle-orm'

import {
  addedUpMessage,
  ALONE_WINDOW_HOURS,
  amountNeedsSecondPerson,
  exitDecides,
} from '~domain/approvals/policy'
import type { AddedUp } from '~domain/approvals/request'
import type { AuditAction } from '~domain/audit/types'
import { inDollars, isDollarAsset, usedDollars } from '~domain/money/dollars'
import type { TransferExit } from '~domain/transfers/ops-gate'
import type { TransferState } from '~domain/transfers/states'
import type { TransferKind } from '~domain/transfers/transfer'
import { lockCustomerMoney } from '~server/customers/customers'
import type { Executor, Tx } from '~server/db/client'
import {
  auditLog,
  demoJourneys,
  screeningHolds,
  transfers,
} from '~server/db/schema'
import type { JourneyCaller } from '~server/demo/journeys'
import { demoMode } from '~server/demo/mode'
import { getRouteRuntime } from '~server/http/runtime'

/**
 * What one member of staff let through for one customer with nobody else.
 * It is added to the amount of the next action, so a payment released in
 * parts needs a second person as the whole of it would.
 *
 * It is a sum of money and not of actions. One send can pass two gates, a hold
 * and its Travel Rule record, and counts once.
 */

/** Whether an action on some money takes a second person now. */
export interface SecondPerson {
  needed: boolean
  /** Why, when the amount alone would take one: a sentence for whoever acts. */
  because: string | null
  /** The same for the request, which another person reads. */
  addedUp: AddedUp
}

export interface Question {
  /** The person who acts. */
  actorId: string
  /** The record they act on. */
  record: { customerId: string; asset: string; amount: bigint }
  /**
   * The transfer whose money that is. What the person decided about the same
   * one before is not added to it.
   */
  transferId: string
  /** In demo mode, the browser of the person. */
  journey?: JourneyCaller | null
}

/** For the page of a record. Nothing is locked. */
export async function secondPersonFor(
  db: Executor,
  question: Question
): Promise<SecondPerson> {
  const { secondApprovalFrom: from } = getRouteRuntime()
  // Off, or two people for this amount whatever came before it
  const alone =
    from === null || amountNeedsSecondPerson(from, question.record)
      ? 0n
      : await letThroughAlone(db, question)
  const because = addedUpMessage(from, question.record, alone)
  return {
    needed: amountNeedsSecondPerson(from, question.record, alone),
    because,
    addedUp: because === null ? {} : { alone: usedDollars(alone) },
  }
}

/**
 * For the action itself. The caller holds the lock of the record, and the
 * customer's row is taken here: two actions at the same moment are added up
 * one after the other.
 *
 * `onlyAsk` is what the page promised. It says "nothing happens until
 * somebody else approves it", and by the time the button is pressed the day
 * may be over that made the sum too large. It asks all the same.
 */
export async function secondPersonForAction(
  tx: Tx,
  { onlyAsk = false, ...question }: Question & { onlyAsk?: boolean }
): Promise<SecondPerson> {
  if (getRouteRuntime().secondApprovalFrom !== null) {
    await lockCustomerMoney(tx, question.record.customerId)
  }
  const second = await secondPersonFor(tx, question)
  return { ...second, needed: second.needed || onlyAsk }
}

const ACTIONS = [
  'compliance.hold.released',
  'transfers.travel_rule.approved',
  'transfers.transfer.unparked',
] as const satisfies readonly AuditAction[]

/** The transfer that a row of the audit log is about, of its hold or its own. */
const transferOf = sql`coalesce(${transfers.id}::text, ${screeningHolds.subjectId})`

/**
 * In the demo every visitor is the same Riley. What another visitor released
 * must not count for the next, so only records of the same browser do.
 */
const ofThisTour = (journey: Question['journey']): SQL | undefined =>
  demoMode()
    ? sql`${transferOf} in (
        select ${demoJourneys.recordId} from ${demoJourneys}
         where ${demoJourneys.recordType} = 'transfer'
           and ${demoJourneys.journey} = ${journey?.journey ?? null})`
    : undefined

/**
 * Read from the audit log: each of these actions writes its row in the
 * transaction that does it, and nobody can change it. What a second person
 * approved names the request, and does not count. Two people saw it.
 */
async function letThroughAlone(
  db: Executor,
  { actorId, record, transferId, journey }: Question
): Promise<bigint> {
  const since = new Date(
    getRouteRuntime().now().getTime() - ALONE_WINDOW_HOURS * 3_600_000
  )
  const idOf = (type: string) =>
    sql`(case when ${auditLog.entityType} = ${type} then ${auditLog.entityId}::uuid end)`
  const rows = await db
    .select({
      // A hold is on a transfer, and names it
      transferId: sql<string>`${transferOf}`,
      kind: transfers.kind,
      asset: sql<string>`coalesce(${transfers.asset}, ${screeningHolds.asset})`,
      amount:
        sql`coalesce(${transfers.amount}, ${screeningHolds.amount})`.mapWith(
          transfers.amount
        ),
      action: auditLog.action,
      before: auditLog.before,
      after: auditLog.after,
    })
    .from(auditLog)
    .leftJoin(transfers, eq(transfers.id, idOf('transfer')))
    .leftJoin(screeningHolds, eq(screeningHolds.id, idOf('screening_hold')))
    .where(
      and(
        eq(auditLog.actorType, 'operator'),
        eq(auditLog.actorId, actorId),
        gt(auditLog.at, since),
        inArray(auditLog.action, [...ACTIONS]),
        sql`${auditLog.after} ->> 'approvalId' is null`,
        sql`coalesce(${transfers.customerId}, ${screeningHolds.customerId}) = ${record.customerId}`,
        sql`${transferOf} <> ${transferId}`,
        ofThisTour(journey)
      )
    )
  // By transfer, so each of them counts once
  const letThrough = new Map(
    rows
      .filter(
        ({ action, kind, before, after }) =>
          action !== 'transfers.transfer.unparked' ||
          decided(kind!, before, after)
      )
      .map(({ transferId: id, asset, amount }) => [
        id,
        isDollarAsset(asset) ? inDollars(asset, amount) : 0n,
      ])
  )
  return [...letThrough.values()].reduce((sum, dollars) => sum + dollars, 0n)
}

/** Whether a parked transfer was moved on by a decision about its money. */
function decided(kind: TransferKind, before: unknown, after: unknown): boolean {
  const was = before as {
    parkedFrom: TransferState
    reason: string | null
    customerFreezes?: number
  }
  const is = after as { state: TransferExit; customerFreezes?: number }
  return exitDecides(
    {
      kind,
      parkedFrom: was.parkedFrom,
      failureReason: was.reason,
      // Both rows have the count when it changed, and neither otherwise
      frozenSince: was.customerFreezes !== is.customerFreezes,
    },
    is.state
  )
}
