import 'server-only'

import { eq } from 'drizzle-orm'

import {
  CONVERSION_REASONS,
  conversionReasonFromProvider,
  conversionMachine,
  conversionPollDelayMs,
  type ConversionDirection,
} from '~domain/conversions/conversion'
import type { Journal } from '~domain/ledger/journal'
import {
  burnConfirmed,
  burnLocked,
  burnReserved,
  burnSubmitted,
  mintAccepted,
  mintConfirmed,
  mintLocked,
  type ConversionInput,
  type Template,
} from '~domain/ledger/templates'
import { ranBefore } from '~domain/outbox/events'
import { writeAudit } from '~server/audit/write'
import { whyItStops } from '~server/customers/standing'
import type { Tx } from '~server/db/client'
import { conversions } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'
import type { RecordRef } from '~server/ledger/port'
import { leftByLostRun, post } from '~server/ledger/post'
import type { OutboxEvent } from '~server/outbox/handlers'
import { classifyProviderError } from '~server/providers/errors'
import { issuerProvider } from '~server/providers/issuer'
import { providerKey } from '~server/providers/key'
import { recordTransition } from '~server/transitions/record'

import { CONVERSION_AGGREGATE } from './events'
import { lockConversion, type Conversion } from './store'

/**
 * The outbox handlers that move a conversion along.
 *
 * The ledger has four steps, and the record three states that are not
 * final. Reserve and submit are posted together, in the transaction
 * that takes in the issuer's acceptance, so no commit leaves a
 * conversion with one and not the other. Until the issuer accepts, the
 * customer's money stays locked and shows in their balances.
 */

const SYSTEM = { type: 'system' } as const

/**
 * The steps that are one journal each. Reserve and submit are two
 * journals that are one step: see reservedAndSubmitted.
 */
type Steps = Record<'locked' | 'confirmed', Template<ConversionInput>>

const STEPS: Record<ConversionDirection, Steps> = {
  mint: { locked: mintLocked, confirmed: mintConfirmed },
  burn: { locked: burnLocked, confirmed: burnConfirmed },
}

/** What its posts are about. */
const aboutOf = ({ id }: Conversion): RecordRef => ({ type: 'conversion', id })

const inputOf = (conversion: Conversion): ConversionInput => ({
  conversionId: conversion.id,
  customerId: conversion.customerId,
  usdAmount: conversion.usdAmount,
})

/**
 * The journals of reserve and submit, in the order they are posted.
 * Always posted together, in one call. A mint takes them from
 * mintAccepted, the one way the ledger posts them, so its reserve is
 * never posted without its submit.
 */
export function reservedAndSubmitted(
  conversion: Conversion
): readonly Journal[] {
  const input = inputOf(conversion)
  return conversion.direction === 'mint'
    ? mintAccepted(input)
    : [burnReserved(input), burnSubmitted(input)]
}

/**
 * The journals that undo reservedAndSubmitted, the submit first. Posted
 * together, in one call, as the two they undo were.
 */
function reservedAndSubmittedReverted(
  conversion: Conversion
): readonly Journal[] {
  const input = inputOf(conversion)
  return conversion.direction === 'mint'
    ? mintAccepted.revert(input)
    : [burnSubmitted.revert(input), burnReserved.revert(input)]
}

/** The journals that undo every step a conversion has posted, last one first. */
function undoOf(conversion: Conversion): readonly Journal[] {
  const unlock = STEPS[conversion.direction].locked.revert(inputOf(conversion))
  return conversion.state === 'submitted'
    ? [...reservedAndSubmittedReverted(conversion), unlock]
    : [unlock]
}

/**
 * Fails a conversion: reverts every step it posted, last one first,
 * and writes the failed state with its transition and an audit row.
 */
async function fail(
  tx: Tx,
  conversion: Conversion,
  reason: string,
  detail: Record<string, unknown> = {}
) {
  conversionMachine.assertTransition(conversion.state, 'failed')
  const undo = undoOf(conversion)
  await post(tx, aboutOf(conversion), ...undo)

  await tx
    .update(conversions)
    .set({ state: 'failed', reasonCode: reason, nextAttemptAt: null })
    .where(eq(conversions.id, conversion.id))
  await recordTransition(tx, {
    aggregateType: CONVERSION_AGGREGATE,
    aggregateId: conversion.id,
    from: conversion.state,
    to: 'failed',
    reason,
    detail: { ...detail, reverted: undo.map((journal) => journal.kind) },
    actor: SYSTEM,
  })
  await writeAudit(tx, {
    actor: SYSTEM,
    trigger: 'system',
    action: 'conversions.conversion.failed',
    entity: { type: 'conversion', id: conversion.id },
    before: { state: conversion.state },
    after: { state: 'failed', reason },
  })
}

/**
 * `conversion.created`: sends the conversion to the issuer. The
 * issuer's idempotency key is `mint:<conversionId>` or
 * `burn:<conversionId>` (providerKey): the conversion and the step,
 * never the event, so a retry or a requeue under any event reaches the
 * same request at the issuer instead of minting or burning twice.
 *
 * - Accepted: reserve and submit are posted together, and the
 *   conversion is `submitted`.
 * - A failure worth another try is thrown for the outbox to retry. The
 *   money stays locked meanwhile.
 * - A final refusal fails the conversion and undoes the lock. When a
 *   run that was lost has undone it, the conversion fails without the
 *   issuer (leftByLostRun).
 * - Nothing goes to the issuer for an account that is frozen, or was since
 *   the customer asked: the conversion fails and the lock is undone. When
 *   an earlier try may have got through, only the issuer can say. It is
 *   asked, and a request it has goes on to its end. What it gives stays in
 *   the account.
 */
export async function submitConversion(
  tx: Tx,
  event: OutboxEvent
): Promise<void> {
  const conversion = await lockConversion(tx, event.aggregateId)
  if (!conversion || conversion.state !== 'locked') return
  conversionMachine.assertTransition(conversion.state, 'submitted')
  if (
    ranBefore(event) &&
    (await leftByLostRun(tx, aboutOf(conversion), ...undoOf(conversion)))
      .length > 0
  ) {
    // The issuer refused it then, so it is not asked for it again
    return fail(tx, conversion, CONVERSION_REASONS.issuer_rejected)
  }
  const now = getRouteRuntime().now()
  const issuer = issuerProvider.get()
  const request = {
    key: providerKey(conversion.direction, conversion.id),
    conversionId: conversion.id,
    usdAmount: conversion.usdAmount,
    now,
  }

  let ref: string
  if ((await whyItStops(tx, conversion)) !== null) {
    // Every failure of the question is thrown: the money is given back only
    // once the issuer has said that it has no such request
    const taken = ranBefore(event) ? await issuer.find(request.key, now) : null
    if (!taken) return fail(tx, conversion, CONVERSION_REASONS.account_paused)
    ref = taken.ref
  } else {
    try {
      ;({ ref } = await (conversion.direction === 'mint'
        ? issuer.mint(request)
        : issuer.burn(request)))
    } catch (error) {
      const failure = classifyProviderError(error)
      if (failure.retryable) throw error
      const { code, providerReason } = conversionReasonFromProvider(
        failure.code,
        CONVERSION_REASONS.issuer_rejected
      )
      return fail(tx, conversion, code, {
        message: failure.message,
        ...(providerReason === null ? {} : { providerReason }),
      })
    }
  }

  await post(tx, aboutOf(conversion), ...reservedAndSubmitted(conversion))
  await tx
    .update(conversions)
    .set({
      state: 'submitted',
      providerRef: ref,
      attempt: 0,
      nextAttemptAt: new Date(now.getTime() + conversionPollDelayMs(1)),
      // Polling starts now, and its maximum age is counted from here
      pollingSince: now,
    })
    .where(eq(conversions.id, conversion.id))
  await recordTransition(tx, {
    aggregateType: CONVERSION_AGGREGATE,
    aggregateId: conversion.id,
    from: 'locked',
    to: 'submitted',
    detail: { providerRef: ref },
    actor: SYSTEM,
  })
  // Reserve and submit moved money the customer sees: the move has its row
  await writeAudit(tx, {
    actor: SYSTEM,
    trigger: 'system',
    action: 'conversions.conversion.submitted',
    entity: { type: 'conversion', id: conversion.id },
    before: { state: 'locked' },
    after: { state: 'submitted', providerRef: ref },
  })
}

/**
 * `conversion.poll`: asks the issuer where a submitted conversion
 * stands. Confirmed posts the last step. Failed reverts submit,
 * reserve and lock. Pending changes nothing. Every error is thrown:
 * the issuer holds the request, so this side never gives up on it.
 */
export async function pollConversion(
  tx: Tx,
  event: OutboxEvent
): Promise<void> {
  const conversion = await lockConversion(tx, event.aggregateId)
  if (
    !conversion ||
    conversion.state !== 'submitted' ||
    !conversion.providerRef
  ) {
    return
  }
  const now = getRouteRuntime().now()
  const answer = await issuerProvider.get().status(conversion.providerRef, now)
  const confirmed = STEPS[conversion.direction].confirmed(inputOf(conversion))

  // Of an end that a lost run has posted, the ledger says which it was, and
  // no other can be. The issuer is heard for its reason
  const [left] = ranBefore(event)
    ? await leftByLostRun(
        tx,
        aboutOf(conversion),
        confirmed,
        ...undoOf(conversion)
      )
    : []
  const status = !left
    ? answer.status
    : left.kind === confirmed.kind
      ? 'confirmed'
      : 'failed'

  if (status === 'pending') return
  if (answer.status !== 'pending' && answer.status !== status) {
    // The issuer says something else by now, so its ACUSD or its dollars are
    // not where the conversion says. Staff have to know
    await writeAudit(tx, {
      actor: SYSTEM,
      action: 'conversions.conversion.ended_by_lost_run',
      entity: { type: 'conversion', id: conversion.id },
      severity: 'high',
      trigger: 'system',
      before: { state: conversion.state },
      after: { state: status, issuerSays: answer.status },
    })
  }
  if (status === 'failed') {
    // The issuer's reason as one of ours, its own words in the detail
    const { code, providerReason } = conversionReasonFromProvider(
      answer.reason,
      CONVERSION_REASONS.chain_failed
    )
    return fail(
      tx,
      conversion,
      code,
      providerReason === null ? {} : { providerReason }
    )
  }

  conversionMachine.assertTransition(conversion.state, 'confirmed')
  await post(tx, aboutOf(conversion), confirmed)
  await tx
    .update(conversions)
    .set({ state: 'confirmed', confirmedAt: now, nextAttemptAt: null })
    .where(eq(conversions.id, conversion.id))
  await recordTransition(tx, {
    aggregateType: CONVERSION_AGGREGATE,
    aggregateId: conversion.id,
    from: 'submitted',
    to: 'confirmed',
    actor: SYSTEM,
  })
  await writeAudit(tx, {
    actor: SYSTEM,
    trigger: 'system',
    action: 'conversions.conversion.confirmed',
    entity: { type: 'conversion', id: conversion.id },
    before: { state: 'submitted' },
    after: { state: 'confirmed' },
  })
}
