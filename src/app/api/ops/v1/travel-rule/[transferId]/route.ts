import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { journeyCallerOf } from '~server/demo/journeys'
import { getTravelRuleContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { isMovingByItself } from '~server/transfers/read'
import { findTravelRule, travelRuleView } from '~server/travel-rule/ops'
import { kickBackgroundWork } from '~server/work/kick'

export const GET = defineRoute(getTravelRuleContract)(async ({
  auth,
  db,
  params,
  permissions,
  request,
  session,
}) => {
  const { body, moving } = await readSnapshot(db as Db, async (tx) => {
    const found = await findTravelRule(tx, params.transferId, session.user.id)
    return {
      body: await travelRuleView(tx, {
        ...found,
        auth,
        viewer: {
          id: session.user.id,
          permissions,
          journey: journeyCallerOf(request),
        },
        answers: 'read',
      }),
      moving: isMovingByItself(found.transfer),
    }
  })
  // Someone who watches a send keeps it moving, as on its own page
  if (moving) kickBackgroundWork()
  return { status: 200, body }
})
