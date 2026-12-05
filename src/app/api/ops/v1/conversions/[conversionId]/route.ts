import {
  findOpsConversion,
  opsConversionView,
} from '~server/conversions/ops-read'
import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { journeyCallerOf } from '~server/demo/journeys'
import { getOpsConversionContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { recordOr404 } from '~server/orders/ops-shared'

export const GET = defineRoute(getOpsConversionContract)(async ({
  auth,
  db,
  now,
  params,
  permissions,
  request,
  session,
}) => {
  // The conversion, its moves, journals and events at one moment. One
  // on the caller's own account does not exist, to them.
  const body = await readSnapshot(db as Db, async (tx) =>
    opsConversionView(tx, {
      conversion: recordOr404(
        await findOpsConversion(tx, params.conversionId, session.user.id),
        'conversion'
      ),
      auth,
      viewer: {
        id: session.user.id,
        permissions,
        journey: journeyCallerOf(request),
      },
      now,
    })
  )
  return { status: 200, body }
})
