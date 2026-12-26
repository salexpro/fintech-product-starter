import { isTourMoving } from '~domain/demo/tour'
import { demoOnly } from '~server/demo/route-guard'
import { demoTour } from '~server/demo/tour'
import { getDemoTourContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { kickBackgroundWork } from '~server/work/kick'

export const GET = demoOnly(
  defineRoute(getDemoTourContract)(async ({ request, session, db, now }) => {
    const tour = await demoTour(db, {
      headers: request.headers,
      userId: session.user.id,
      now,
    })
    // Someone who watches a payment keeps it moving (ADR 0007), also from
    // a page that does not show it
    if (tour?.payment && isTourMoving(tour.payment.stage)) kickBackgroundWork()
    return { status: 200, body: { tour } }
  })
)
