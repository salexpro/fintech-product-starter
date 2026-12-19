import { listPartnerTransfersContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { listPartnerTransfers } from '~server/integrations/partner'

export const GET = defineRoute(listPartnerTransfersContract)(
  async ({ db, query }) => ({
    status: 200,
    body: await listPartnerTransfers(db, {
      cursor: query.cursor,
      limit: query.limit ?? 50,
    }),
  })
)
