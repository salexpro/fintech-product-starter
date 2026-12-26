import 'server-only'

import { and, eq, gte, sql } from 'drizzle-orm'
import { headers } from 'next/headers'

import { APPROVAL_SUBJECTS } from '~domain/approvals/request'
import { screeningEventType } from '~domain/compliance/screening'
import { personaByKey, PERSONAS, type PersonaKey } from '~domain/demo/personas'
import {
  isTourMoving,
  TOUR_AMOUNT,
  TOUR_LATE_MS,
  TOUR_LIFETIME_MS,
  tourStageOf,
  type Tour,
  type TourObstacle,
  type TourPayment,
} from '~domain/demo/tour'
import { ASSETS } from '~domain/money/assets'
import { parseDecimal } from '~domain/money/decimal'
import {
  handlerPausedSwitch,
  OUTBOX_PAUSED_SWITCH,
} from '~domain/outbox/events'
import { TRANSFER_EVENTS } from '~domain/transfers/events'
import type { TransferState } from '~domain/transfers/states'
import { TRANSFER_AGGREGATE } from '~domain/transfers/transfer'
import { readTourMark } from '~lib/demo/tour-mark'
import { secondPersonFor } from '~server/approvals/alone'
import { customerOfUser } from '~server/customers'
import type { Executor } from '~server/db/client'
import {
  approvalRequests,
  customers,
  demoJourneys,
  screeningHolds,
  transfers,
  travelRuleRecords,
} from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'
import { limitsOf, type RoomContext } from '~server/limits/room'
import { getPageAccess } from '~server/pages/access'
import { switchesOn } from '~server/system/switches'

import { journeyCallerOf } from './journeys'
import { demoMeta } from './meta'
import { demoMode } from './mode'

/**
 * The tour of the demo, as far as the server knows it: whether one is
 * on in this browser, and how far the visitor's own payment is.
 *
 * Every visitor is the same Jordan, so the payment is found by the
 * browser's journey, whose cookie the server signed: a visitor is shown
 * the one they made and nobody else's. This file only reads. The
 * decision itself is asked again by the gate of the hold
 * (needsSameTour in src/domain/ops/gate.ts).
 */

/** The demo person this user is, or null for anyone else. */
export const personaKeyOf = (userId: string): PersonaKey | null =>
  PERSONAS.find((persona) => persona.id === userId)?.key ?? null

/**
 * The kind of event that moves a payment on from each state. With it paused,
 * the payment stays there. A test compares it with the handlers there are.
 */
export const MOVED_ON_BY: Partial<Record<TransferState, string>> = {
  created: TRANSFER_EVENTS.created,
  // Somebody decided, and the payment has not heard of it
  held: screeningEventType(TRANSFER_AGGREGATE),
  exchanging: TRANSFER_EVENTS.travel_rule_due,
  submitting: TRANSFER_EVENTS.cleared,
  submitted: TRANSFER_EVENTS.status_due,
}

/**
 * The payment the tour follows: the first one of this browser since the
 * start that a check stopped. While there is none, the newest one it
 * made, so the bar can say why that one was let through.
 *
 * The rows since the start come from the index of Jordan's transfers,
 * and each one's journey by its primary key.
 */
async function paymentOf(
  db: Executor,
  journey: string,
  { since, now }: { since: Date; now: Date }
): Promise<{ payment: TourPayment; state: TransferState } | null> {
  const [found] = await db
    .select({
      transferId: transfers.id,
      transfer: transfers.state,
      customerId: transfers.customerId,
      asset: transfers.asset,
      amount: transfers.amount,
      holdId: transfers.holdId,
      hold: screeningHolds.state,
      record: travelRuleRecords.state,
      heldBy: travelRuleRecords.heldBy,
      approvalId: approvalRequests.id,
      askedBy: approvalRequests.requestedBy,
      changedAt:
        sql<Date>`greatest(${transfers.updatedAt}, ${screeningHolds.updatedAt}, ${travelRuleRecords.updatedAt})`.mapWith(
          transfers.updatedAt
        ),
    })
    .from(transfers)
    .innerJoin(customers, eq(customers.id, transfers.customerId))
    .innerJoin(
      demoJourneys,
      and(
        eq(demoJourneys.recordType, 'transfer'),
        eq(demoJourneys.recordId, sql`${transfers.id}::text`),
        eq(demoJourneys.journey, journey)
      )
    )
    .leftJoin(
      screeningHolds,
      eq(screeningHolds.id, sql`${transfers.holdId}::uuid`)
    )
    .leftJoin(travelRuleRecords, eq(travelRuleRecords.transferId, transfers.id))
    .leftJoin(
      approvalRequests,
      and(
        eq(approvalRequests.subjectType, APPROVAL_SUBJECTS['hold.release']),
        eq(approvalRequests.subjectId, transfers.holdId),
        eq(approvalRequests.state, 'pending')
      )
    )
    .where(
      and(
        eq(customers.userId, personaByKey('jordan')!.id),
        eq(transfers.kind, 'withdrawal'),
        gte(transfers.createdAt, since)
      )
    )
    .orderBy(
      sql`${transfers.holdId} is null`,
      sql`case when ${transfers.holdId} is null then null else ${transfers.createdAt} end`,
      sql`${transfers.createdAt} desc`
    )
    .limit(1)
  if (!found) return null
  const stage = tourStageOf(found)
  const payment = {
    transferId: found.transferId,
    holdId: found.holdId,
    stage,
    toExchange: found.heldBy === 'provider',
    // Also for a small one, once this visitor has let enough through
    twoPeople: (
      await secondPersonFor(db, {
        actorId: personaByKey('riley')!.id,
        record: found,
        transferId: found.transferId,
        journey: { journey },
      })
    ).needed,
    request: found.approvalId
      ? {
          approvalId: found.approvalId,
          askedBy: found.askedBy ? personaKeyOf(found.askedBy) : null,
        }
      : null,
    changedAt: found.changedAt.toISOString(),
    late:
      isTourMoving(stage) &&
      now.getTime() - found.changedAt.getTime() > TOUR_LATE_MS,
  }
  return { payment, state: found.transfer }
}

/** Whether somebody has paused the work that a payment in this state waits for. */
async function isPaused(
  db: Executor,
  state: TransferState | undefined
): Promise<boolean> {
  const type = state && MOVED_ON_BY[state]
  const on = await switchesOn(db, [
    OUTBOX_PAUSED_SWITCH,
    ...(type ? [handlerPausedSwitch(type)] : []),
  ])
  return on.size > 0
}

/**
 * What keeps Jordan from sending what the tour asks for, from this browser.
 * It is what the form would be refused for, so the bar never asks for a
 * payment that cannot be made.
 */
async function obstacleOf(
  db: Executor,
  jordan: string,
  { journey, now }: Pick<RoomContext, 'journey' | 'now'>
): Promise<TourObstacle | null> {
  const customer = await customerOfUser(db, jordan)
  if (!customer) return null
  const { withdrawal } = await limitsOf(db, {
    customerId: customer.id,
    journey,
    now,
  })
  const room = withdrawal.room.ACUSD
  const units = (decimal: string) => parseDecimal(decimal, ASSETS.ACUSD.scale)
  if (units(room.now) >= units(TOUR_AMOUNT)) return null
  return room.stop === 'BALANCE' ? 'balance' : 'limit'
}

/**
 * The tour that is on in this browser, or null when none is: nobody
 * started one, the visitor left it, or it is from before the nightly
 * reset, which took the payment with it.
 */
export async function demoTour(
  db: Executor,
  input: {
    headers: Pick<Headers, 'get'>
    /** The user who is signed in, or null. */
    userId: string | null
    now: Date
  }
): Promise<Tour | null> {
  if (!demoMode()) return null
  const mark = readTourMark(input.headers.get('cookie'))
  if (!mark) return null
  if (input.now.getTime() - mark.startedAt.getTime() > TOUR_LIFETIME_MS) {
    return null
  }
  const meta = await demoMeta(db)
  if (!meta || mark.startedAt < (meta.resetAt ?? meta.seededAt)) return null

  const { userId, now } = input
  const journey = journeyCallerOf(input)
  const found = journey?.journey
    ? await paymentOf(db, journey.journey, { since: mark.startedAt, now })
    : null
  const payment = found?.payment ?? null
  const viewer = userId === null ? null : personaKeyOf(userId)
  // Only while the next thing to do is to send
  const sends =
    viewer === 'jordan' && (!payment || payment.stage === 'unstopped')
  return {
    payment,
    viewer,
    reached: mark.reached,
    paused: await isPaused(db, found?.state),
    obstacle: sends ? await obstacleOf(db, userId!, { journey, now }) : null,
  }
}

/**
 * The tour for the page being rendered. Null as well when the database
 * does not answer: the page under the bar says that.
 */
export async function pageTour(): Promise<Tour | null> {
  if (!demoMode()) return null
  const access = await getPageAccess()
  if (access.status !== 'ready' && access.status !== 'signed_out') return null
  const { db, now } = getRouteRuntime()
  try {
    return await demoTour(db, {
      headers: await headers(),
      userId: access.status === 'ready' ? access.session.user.id : null,
      now: now(),
    })
  } catch {
    return null
  }
}
