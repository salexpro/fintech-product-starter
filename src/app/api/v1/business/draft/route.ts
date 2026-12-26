import { businessStatusOf } from '~domain/business/status'
import { saveBusinessDraft } from '~server/business/customer'
import { requireCustomer } from '~server/customers/require'
import type { Tx } from '~server/db/client'
import { saveBusinessDraftContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const PUT = defineRoute(saveBusinessDraftContract)(async ({
  session,
  body,
  db,
  audit,
  requestId,
  now,
}) => {
  // A write route always runs in a transaction
  const tx = db as Tx
  const customer = await requireCustomer(tx, session)
  const application = await saveBusinessDraft(tx, {
    customer,
    details: body,
    applicantName: session.user.name,
    actor: { type: 'user', id: session.user.id },
    audit,
    requestId,
    now,
  })
  return {
    status: 200,
    body: {
      applicationId: application.id,
      status: businessStatusOf({ customer, application }),
    },
  }
})
