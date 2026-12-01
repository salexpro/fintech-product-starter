import { isConversionFinal } from '~domain/conversions/conversion'
import { API_ERROR_CODES } from '~lib/api/problem'
import {
  CONVERSION_AGGREGATE,
  conversionTimeline,
  conversionView,
  findCustomerConversion,
} from '~server/conversions'
import { requireCustomer } from '~server/customers'
import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { getConversionContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import { timelineOf } from '~server/transitions/record'
import { kickBackgroundWork } from '~server/work/kick'

export const GET = defineRoute(getConversionContract)(async ({
  db,
  session,
  params,
}) => {
  const customer = await requireCustomer(db, session)
  // The row and its moves at one moment, so the card never contradicts
  // its timeline. A read route gets the pool, not a transaction.
  const read = await readSnapshot(db as Db, async (tx) => {
    const conversion = await findCustomerConversion(
      tx,
      customer.id,
      params.conversionId
    )
    if (!conversion) return null
    const transitions = await timelineOf(
      tx,
      CONVERSION_AGGREGATE,
      conversion.id
    )
    return { conversion, transitions }
  })
  if (!read) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no conversion with this id.',
    })
  }
  const { conversion, transitions } = read
  // Someone is watching one that is in progress: keep it moving
  if (!isConversionFinal(conversion.state)) kickBackgroundWork()

  return {
    status: 200,
    body: {
      conversion: conversionView(conversion),
      timeline: conversionTimeline(conversion, transitions),
    },
  }
})
