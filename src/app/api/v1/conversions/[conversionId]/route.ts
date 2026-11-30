import { isConversionFinal } from '~domain/conversions/conversion'
import { API_ERROR_CODES } from '~lib/api/problem'
import {
  CONVERSION_AGGREGATE,
  conversionTimeline,
  conversionView,
  findCustomerConversion,
} from '~server/conversions'
import { requireCustomer } from '~server/customers'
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
  const conversion = await findCustomerConversion(
    db,
    customer.id,
    params.conversionId
  )
  if (!conversion) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no conversion with this id.',
    })
  }
  // Someone is watching one that is in progress: keep it moving
  if (!isConversionFinal(conversion.state)) kickBackgroundWork()

  const transitions = await timelineOf(db, CONVERSION_AGGREGATE, conversion.id)
  return {
    status: 200,
    body: {
      conversion: conversionView(conversion),
      timeline: conversionTimeline(conversion, transitions),
    },
  }
})
