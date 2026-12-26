import { listOpsOrdersContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { decodeOpsOrderCursor, listOpsOrders } from '~server/orders/ops-read'
import { invalidCursor, OPS_PAGE_SIZE } from '~server/orders/ops-shared'

export const GET = defineRoute(listOpsOrdersContract)(async ({
  auth,
  db,
  now,
  query,
  session,
}) => {
  const view = query.view ?? 'all'
  const cursor = query.cursor ? decodeOpsOrderCursor(query.cursor, view) : null
  if (query.cursor && !cursor) throw invalidCursor()

  const page = await listOpsOrders(db, {
    view,
    filters: {
      state: query.state,
      side: query.side,
      symbol: query.symbol,
      customerId: query.customerId,
      orderId: query.orderId,
      search: query.search,
    },
    cursor,
    limit: query.limit ?? OPS_PAGE_SIZE,
    // The app's clock: the one the sweeper counts stuck orders with
    now,
    viewerId: session.user.id,
    auth,
  })
  return { status: 200, body: page }
})
