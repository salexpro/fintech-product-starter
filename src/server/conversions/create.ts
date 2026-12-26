import 'server-only'

import type { AuditActorType, AuditTrigger } from '~domain/audit/types'
import {
  checkConversionSize,
  CONVERSION_ERROR_CODES,
  type ConversionDirection,
} from '~domain/conversions/conversion'
import { burnLocked, mintLocked } from '~domain/ledger/templates'
import { writeAudit } from '~server/audit/write'
import { freezesOf } from '~server/customers/standing'
import type { Tx } from '~server/db/client'
import { requestRecordId } from '~server/db/record-id'
import { conversions } from '~server/db/schema'
import { InsufficientFundsError } from '~server/ledger/errors'
import { postNew } from '~server/ledger/post'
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
  /**
   * The Idempotency-Key of the request. The conversion's id is made from
   * it, and it is kept on the row, so a second conversion under the same
   * key is refused.
   */
  idempotencyKey?: string | null
  /** The app's clock. */
  now: Date
  actor: { type: AuditActorType; id?: string }
  trigger: AuditTrigger
  requestId?: string
}

/**
 * Requests a conversion, in the caller's transaction: writes the
 * conversion as `locked` with its first transition and an audit row,
 * appends the event that sends it to the issuer, and locks what it
 * converts from (dollars for a mint, ACUSD for a burn). The lock is the
 * last write, so nothing can fail after it and leave money set aside
 * for no conversion.
 *
 * Nothing is sent to the issuer here, and nothing more is posted: the
 * money stays locked until the issuer accepts the request (see
 * docs/flows/conversion.md).
 *
 * It throws ConversionRefusedError when there is not enough to
 * convert, and leaves nothing behind when it does: all of it is written
 * in a savepoint.
 */
export async function requestConversion(
  tx: Tx,
  input: RequestConversionInput
): Promise<Conversion> {
  const { customerId, direction, usdAmount, now } = input
  if (checkConversionSize(usdAmount) !== 'ok') {
    throw new RangeError('The amount is outside the conversion size limits')
  }
  const conversionId = requestRecordId(
    'conversions',
    customerId,
    input.idempotencyKey
  )
  const lock = { conversionId, customerId, usdAmount }

  return tx.transaction(async (savepoint) => {
    const [conversion] = await savepoint
      .insert(conversions)
      .values({
        id: conversionId,
        customerId,
        direction,
        usdAmount,
        state: 'locked',
        idempotencyKey: input.idempotencyKey ?? null,
        customerFreezes: freezesOf(customerId),
        // From the app's clock, to the millisecond: the list pages on it
        createdAt: now,
      })
      .returning()

    await recordTransition(savepoint, {
      aggregateType: CONVERSION_AGGREGATE,
      aggregateId: conversion.id,
      from: null,
      to: 'locked',
      detail: { direction },
      actor: input.actor,
      requestId: input.requestId,
    })
    await writeAudit(savepoint, {
      actor: input.actor,
      trigger: input.trigger,
      requestId: input.requestId,
      action: 'conversions.conversion.requested',
      entity: { type: 'conversion', id: conversion.id },
      after: { direction, usdAmount },
    })
    await append(savepoint, {
      aggregateType: CONVERSION_AGGREGATE,
      aggregateId: conversion.id,
      type: CONVERSION_EVENTS.created,
      key: 'created',
      payload: { conversionId: conversion.id },
    })

    try {
      await postNew(
        savepoint,
        { type: 'conversion', id: conversion.id },
        direction === 'mint' ? mintLocked(lock) : burnLocked(lock)
      )
    } catch (error) {
      if (!(error instanceof InsufficientFundsError)) throw error
      throw new ConversionRefusedError(
        CONVERSION_ERROR_CODES.insufficient_funds,
        CONVERSION_REFUSAL_COPY[direction],
        { cause: error }
      )
    }
    return conversion
  })
}
