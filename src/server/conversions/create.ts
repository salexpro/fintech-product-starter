import 'server-only'

import type { AuditActorType, AuditTrigger } from '~domain/audit/types'
import {
  checkConversionSize,
  CONVERSION_ERROR_CODES,
  type ConversionDirection,
} from '~domain/conversions/conversion'
import { burnLocked, mintLocked } from '~domain/ledger/templates'
import { writeAudit } from '~server/audit/write'
import type { Tx } from '~server/db/client'
import { conversions } from '~server/db/schema'
import { InsufficientFundsError } from '~server/ledger/errors'
import { post } from '~server/ledger/post'
import { append } from '~server/outbox/append'
import { recordTransition } from '~server/transitions/record'

import { CONVERSION_REFUSAL_COPY, ConversionRefusedError } from './errors'
import { CONVERSION_AGGREGATE, CONVERSION_EVENTS } from './events'
import type { Conversion } from './store'

export interface RequestConversionInput {
  customerId: string
  direction: ConversionDirection
  /** The dollar amount, in cents. Within the conversion size limits. */
  usdAmount: bigint
  /** The Idempotency-Key of the request, kept on the row. */
  idempotencyKey?: string | null
  /** The app's clock. */
  now: Date
  actor: { type: AuditActorType; id?: string }
  trigger: AuditTrigger
  requestId?: string
}

/**
 * Requests a conversion, in the caller's transaction: locks what it
 * converts from (dollars for a mint, ACUSD for a burn), writes the
 * conversion as `locked` with its first transition and an audit row,
 * and appends the event that sends it to the issuer.
 *
 * Nothing is sent to the issuer here, and nothing more is posted: the
 * money stays locked until the issuer accepts the request (see
 * docs/flows/conversion.md).
 *
 * It throws ConversionRefusedError when there is not enough to
 * convert, and leaves nothing behind when it does: the lock is posted
 * before the row is written.
 */
export async function requestConversion(
  tx: Tx,
  input: RequestConversionInput
): Promise<Conversion> {
  const { customerId, direction, usdAmount, now } = input
  if (checkConversionSize(usdAmount) !== 'ok') {
    throw new RangeError('The amount is outside the conversion size limits')
  }
  const conversionId = crypto.randomUUID()
  const lock = { conversionId, customerId, usdAmount }

  try {
    await post(tx, direction === 'mint' ? mintLocked(lock) : burnLocked(lock))
  } catch (error) {
    if (!(error instanceof InsufficientFundsError)) throw error
    throw new ConversionRefusedError(
      CONVERSION_ERROR_CODES.insufficient_funds,
      CONVERSION_REFUSAL_COPY[direction],
      { cause: error }
    )
  }

  const [conversion] = await tx
    .insert(conversions)
    .values({
      id: conversionId,
      customerId,
      direction,
      usdAmount,
      state: 'locked',
      idempotencyKey: input.idempotencyKey ?? null,
      // From the app's clock, to the millisecond: the list pages on it
      createdAt: now,
    })
    .returning()

  await recordTransition(tx, {
    aggregateType: CONVERSION_AGGREGATE,
    aggregateId: conversion.id,
    from: null,
    to: 'locked',
    detail: { direction },
    actor: input.actor,
    requestId: input.requestId,
  })
  await writeAudit(tx, {
    actor: input.actor,
    trigger: input.trigger,
    requestId: input.requestId,
    action: 'conversions.conversion.requested',
    entity: { type: 'conversion', id: conversion.id },
    after: { direction, usdAmount },
  })
  await append(tx, {
    aggregateType: CONVERSION_AGGREGATE,
    aggregateId: conversion.id,
    type: CONVERSION_EVENTS.created,
    key: 'created',
    payload: { conversionId: conversion.id },
  })
  return conversion
}
