import { alertWatchView } from '~server/alerts/ops'
import { getAlertWatchContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { kickBackgroundWork } from '~server/work/kick'

export const GET = defineRoute(getAlertWatchContract)(async ({ db, now }) => {
  const { isLookDue, ...body } = await alertWatchView(db, now)
  // Somebody who is looking at the watch keeps it going, on a day on which
  // nothing else does
  if (isLookDue) kickBackgroundWork()
  return { status: 200, body }
})
