import {
  decodeOpsConversionCursor,
  listOpsConversions,
} from '~server/conversions/ops-read'
import { listOpsConversionsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { invalidCursor, OPS_PAGE_SIZE } from '~server/orders/ops-shared'

export const GET = defineRoute(listOpsConversionsContract)(async ({
  auth,
  db,
  now,
  query,
  session,
}) => {
  const view = query.view ?? 'all'
  const cursor = query.cursor
    ? decodeOpsConversionCursor(query.cursor, view)
    : null
  if (query.cursor && !cursor) throw invalidCursor()

  const page = await listOpsConversions(db, {
    view,
    filters: {
      state: query.state,
      direction: query.direction,
      customerId: query.customerId,
      conversionId: query.conversionId,
      search: query.search,
    },
    cursor,
    limit: query.limit ?? OPS_PAGE_SIZE,
    // The app's clock: the one the sweeper counts stuck conversions with
    now,
    viewerId: session.user.id,
    auth,
  })
  return { status: 200, body: page }
})
