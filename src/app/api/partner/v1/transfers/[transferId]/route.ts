import { getPartnerTransferContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { getPartnerTransfer } from '~server/integrations/partner'
import { recordOr404 } from '~server/orders/ops-shared'

export const GET = defineRoute(getPartnerTransferContract)(
  async ({ db, params }) => ({
    status: 200,
    body: recordOr404(
      await getPartnerTransfer(db, params.transferId),
      'transfer'
    ),
  })
)
