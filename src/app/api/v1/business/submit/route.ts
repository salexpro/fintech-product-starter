import { businessStatusOf } from '~domain/business/status'
import { businessApplicationById } from '~server/business/applications'
import { submitBusinessApplication } from '~server/business/customer'
import { requireCustomer } from '~server/customers/require'
import type { Tx } from '~server/db/client'
import { submitBusinessContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(submitBusinessContract, {
  // A replay after the application was declined or ran out of time
  // must not answer "being checked" again
  isResourceClosed: async (tx, applicationId) => {
    const application = await businessApplicationById(tx, applicationId)
    return application?.state === 'rejected' || application?.state === 'expired'
  },
})(async ({ session, body, db, audit, requestId, now }) => {
  // A write route always runs in a transaction
  const tx = db as Tx
  const customer = await requireCustomer(tx, session)
  const application = await submitBusinessApplication(tx, {
    customer,
    details: body,
    applicantName: session.user.name,
    actor: { type: 'user', id: session.user.id },
    audit,
    requestId,
    now,
  })
  // The event opens the case with the provider once this has committed
  kickBackgroundWork()
  return {
    status: 200,
    body: {
      applicationId: application.id,
      status: businessStatusOf({ customer, application }),
    },
    resource: { type: 'kyb_application', id: application.id },
  }
})
