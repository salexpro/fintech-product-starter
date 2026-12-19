import { listWebhookDeliveriesContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { listWebhookDeliveries } from '~server/integrations/ops'
import { OPS_PAGE_SIZE } from '~server/orders/ops-shared'

export const GET = defineRoute(listWebhookDeliveriesContract)(
  async ({ db, params, permissions, query, session }) => ({
    status: 200,
    body: await listWebhookDeliveries(db, {
      endpointId: params.endpointId,
      state: query.state,
      cursor: query.cursor,
      limit: query.limit ?? OPS_PAGE_SIZE,
      viewer: { id: session.user.id, permissions },
    }),
  })
)
