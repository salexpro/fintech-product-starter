import 'server-only'

import { eq } from 'drizzle-orm'

import { conversionPollDelayMs } from '~domain/conversions/conversion'
import {
  CONVERSION_OPS_ERROR_CODES,
  conversionOpsGate,
  type ConversionOpsAnswer,
  type ConversionPollNote,
} from '~domain/conversions/ops-gate'
import { API_ERROR_CODES } from '~lib/api/problem'
import { writeAudit } from '~server/audit/write'
import type { AuthAdapter } from '~server/auth/adapter'
import { accessOf } from '~server/authz/roles'
import type { Tx } from '~server/db/client'
import { conversions } from '~server/db/schema'
import { journeyCheckOf, otherTourProblem } from '~server/demo/journeys'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'
import {
  customerRowOf,
  eventFlagsOf,
  recordOr404,
  type OpsViewer,
} from '~server/orders/ops-shared'
import { append } from '~server/outbox/append'

import { CONVERSION_AGGREGATE, CONVERSION_EVENTS } from './events'
import { opsConversionView, type OpsConversionBody } from './ops-read'
import { lockConversion } from './store'

/**
 * A person in ops has polling take a stuck conversion up again: the
 * route POST /api/ops/v1/conversions/{conversionId}/poll-again. It is
 * what the runbook did by hand with an UPDATE, with the checks and the
 * record a person's action needs.
 */

/** The refusal the API sends for an action the gate does not allow. */
function refusalOf(answer: Exclude<ConversionOpsAnswer, { allowed: true }>) {
  switch (answer.reason) {
    case 'CONVERSION_NOT_SUBMITTED':
      return new ApiProblem({
        status: 409,
        code: CONVERSION_OPS_ERROR_CODES.not_submitted,
        detail: answer.message,
      })
    case 'CONVERSION_HELD_BACK':
      return new ApiProblem({
        status: 409,
        code: CONVERSION_OPS_ERROR_CODES.held_back,
        detail: answer.message,
      })
    case 'CONVERSION_CHECK_RUNNING':
      return new ApiProblem({
        status: 409,
        code: CONVERSION_OPS_ERROR_CODES.check_running,
        detail: answer.message,
      })
    case 'CONVERSION_STILL_POLLED':
      return new ApiProblem({
        status: 409,
        code: CONVERSION_OPS_ERROR_CODES.still_polled,
        detail: answer.message,
      })
    case 'CONVERSION_OWN_CUSTOMER':
      return new ApiProblem({
        status: 403,
        code: CONVERSION_OPS_ERROR_CODES.own_customer,
        detail: answer.message,
      })
    case 'DEMO_OTHER_TOUR':
      return otherTourProblem(answer.message)
    case 'CONVERSION_RESOLVE_NOT_PERMITTED':
      return new ApiProblem({
        status: 403,
        code: API_ERROR_CODES.forbidden,
        detail: 'Your role does not allow this.',
      })
  }
}

export interface PollAgainRequest {
  conversionId: string
  expectedVersion: number
  note: ConversionPollNote
  viewer: OpsViewer
  auth: AuthAdapter
  /** The app's clock, the one the sweeper decides with. */
  now: Date
  requestId: string
}

/**
 * Has polling take a conversion up again, in the route's transaction:
 *
 * 1. Lock the row. A conversion on the person's own account is then 404,
 *    as one that does not exist. Compare the version the person looked
 *    at: an old copy is 409 STALE_RECORD.
 * 2. Ask the gate, with the person's roles read again here, and with
 *    the conversion's outbox events: a poll queued behind a dead event
 *    would never run, and one behind an event still being tried would
 *    run right after it.
 * 3. Start polling again from now: `polling_since` is now, so the
 *    sweeper asks for up to another day. The first poll is queued here,
 *    as the sweeper queues one: the attempt is counted, the poll after
 *    it is due after its usual wait, and a `conversion.poll` event keyed
 *    by the attempt goes in the outbox. So the next run of background
 *    work asks the issuer. The attempt goes on from where it was and is
 *    never reset: a poll's key is its attempt, and a key used before
 *    would append nothing.
 * 4. Write an audit row at high severity: who, and why.
 *
 * Nothing else changes. The state stays `submitted`, `created_at`
 * stays the date the customer sees, and no money moves: only the
 * issuer's answer does that, through the poll handler. The caller
 * starts background work once this returns.
 */
export async function pollConversionAgainRequest(
  tx: Tx,
  input: PollAgainRequest
): Promise<OpsConversionBody> {
  const conversion = recordOr404(
    await lockConversion(tx, input.conversionId),
    'conversion'
  )
  // Before anything else: a conversion on the person's own account does
  // not exist to them
  const customer = await customerRowOf(tx, conversion.customerId)
  if (customer.userId === input.viewer.id) recordOr404(null, 'conversion')
  assertFresh(conversion.version, input.expectedVersion)

  const { permissions } = await accessOf(tx, input.viewer.id)
  const viewer = {
    id: input.viewer.id,
    permissions,
    journey: input.viewer.journey,
  }
  // Under the row's lock, so no sweeper appends a poll meanwhile
  const events = await eventFlagsOf(tx, {
    table: conversions,
    idColumn: conversions.id,
    aggregateType: CONVERSION_AGGREGATE,
    id: conversion.id,
  })
  const answer = conversionOpsGate({
    conversion,
    events,
    now: input.now,
    permissions,
    actorId: viewer.id,
    customerUserId: customer.userId,
    journey: await journeyCheckOf(tx, viewer.journey, {
      type: 'conversion',
      id: conversion.id,
    }),
  }).pollAgain
  if (!answer.allowed) throw refusalOf(answer)

  const { now } = input
  const attempt = conversion.attempt + 1
  const [updated] = await tx
    .update(conversions)
    .set({
      pollingSince: now,
      attempt,
      nextAttemptAt: new Date(
        now.getTime() + conversionPollDelayMs(attempt + 1)
      ),
    })
    .where(eq(conversions.id, conversion.id))
    .returning()
  const { appended } = await append(tx, {
    aggregateType: CONVERSION_AGGREGATE,
    aggregateId: conversion.id,
    type: CONVERSION_EVENTS.poll,
    key: `attempt:${attempt}`,
    payload: { conversionId: conversion.id, attempt },
  })
  if (!appended) {
    // The row was locked and its attempt only goes up, so the key is new
    throw new Error(`Conversion ${conversion.id} has a poll for ${attempt}`)
  }

  await writeAudit(tx, {
    actor: { type: 'operator', id: viewer.id },
    action: 'conversions.conversion.polling_restarted',
    entity: { type: 'conversion', id: conversion.id },
    severity: 'high',
    trigger: 'api',
    requestId: input.requestId,
    before: {
      state: conversion.state,
      version: conversion.version,
      pollingSince: conversion.pollingSince,
      attempts: conversion.attempt,
    },
    after: {
      state: updated.state,
      version: updated.version,
      pollingSince: updated.pollingSince,
      attempts: updated.attempt,
      note: input.note,
      customerId: conversion.customerId,
      direction: conversion.direction,
    },
  })
  return opsConversionView(tx, {
    conversion: updated,
    auth: input.auth,
    viewer,
    now,
  })
}
