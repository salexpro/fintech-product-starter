import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import { API_ERROR_CODES } from '~lib/api/problem'
import {
  conversionView,
  isConversionClosed,
  listCustomerConversions,
  requestConversion,
  withConversionProblems,
} from '~server/conversions'
import { requireCustomer } from '~server/customers'
import type { Tx } from '~server/db/client'
import { requireCapability } from '~server/eligibility'
import {
  createConversionContract,
  listConversionsContract,
} from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
// The same opaque cursor as the orders list: a time and an id
import { decodeOrderCursor, encodeOrderCursor } from '~server/orders/store'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(createConversionContract, {
  isResourceClosed: isConversionClosed,
})(async ({ request, requestId, now, session, body, db }) => {
  // A write route always runs in a transaction
  const tx = db as Tx
  const customer = await requireCapability(tx, session, 'convert')
  const conversion = await withConversionProblems(() =>
    requestConversion(tx, {
      customerId: customer.id,
      direction: body.direction,
      usdAmount: body.amount,
      idempotencyKey: request.headers.get(IDEMPOTENCY_KEY_HEADER),
      now,
      actor: { type: 'user', id: session.user.id },
      trigger: 'api',
      requestId,
    })
  )
  // Sends it to the issuer once this has committed
  kickBackgroundWork()
  return {
    status: 201,
    body: { conversion: conversionView(conversion) },
    resource: { type: 'conversion', id: conversion.id },
  }
})

export const GET = defineRoute(listConversionsContract)(async ({
  db,
  session,
  query,
}) => {
  const customer = await requireCustomer(db, session)
  const after = query.cursor
    ? decodeOrderCursor(query.cursor, 'conversions')
    : null
  if (query.cursor && !after) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: 'The cursor is not one this API gave out.',
      errors: [{ path: 'cursor', message: 'Not a cursor from this API' }],
    })
  }
  const page = await listCustomerConversions(db, {
    customerId: customer.id,
    after,
    limit: query.limit,
  })
  return {
    status: 200,
    body: {
      conversions: page.conversions.map(conversionView),
      nextCursor: page.next
        ? encodeOrderCursor(page.next, 'conversions')
        : null,
    },
  }
})
