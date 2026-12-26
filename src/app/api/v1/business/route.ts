import { isBackgroundBusinessApplication } from '~domain/business/application'
import { businessViewOf } from '~server/business/view'
import { requireCustomer } from '~server/customers/require'
import type { Db } from '~server/db/client'
import { getBusinessContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { kickBackgroundWork } from '~server/work/kick'

export const GET = defineRoute(getBusinessContract)(async ({ session, db }) => {
  const customer = await requireCustomer(db, session)
  // A read route gets the pool, so the view can take a snapshot of its own
  const view = await businessViewOf(db as Db, customer)
  // The page asks every few seconds while background work has the next
  // step, and each ask keeps that work moving (ADR 0007)
  if (
    view.application &&
    isBackgroundBusinessApplication(view.application.state)
  ) {
    kickBackgroundWork()
  }
  return { status: 200, body: view }
})
