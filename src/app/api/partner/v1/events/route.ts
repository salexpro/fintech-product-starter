import { listPartnerEventsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { listPartnerEvents } from '~server/integrations/partner'

export const GET = defineRoute(listPartnerEventsContract)(
  async ({ db, query }) => ({
    status: 200,
    body: await listPartnerEvents(db, {
      after: query.after,
      limit: query.limit ?? 50,
    }),
  })
)
