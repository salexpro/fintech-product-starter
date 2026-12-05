import { API_ERROR_CODES } from '~lib/api/problem'
import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { journeyCallerOf } from '~server/demo/journeys'
import { getKycApplicationContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import { applicationWithUser } from '~server/onboarding/review'
import { staffApplicationDetail } from '~server/onboarding/view'

export const GET = defineRoute(getKycApplicationContract)(async ({
  auth,
  params,
  permissions,
  request,
  db,
  session,
}) => {
  // The application and its moves at one moment, so the card never
  // disagrees with its timeline. A read route gets the pool, not a
  // transaction, so the snapshot can open one of its own.
  const body = await readSnapshot(db as Db, async (tx) => {
    // An application about the caller is one that does not exist, to them
    const found = await applicationWithUser(
      tx,
      params.applicationId,
      session.user.id
    )
    if (!found) {
      throw new ApiProblem({
        status: 404,
        code: API_ERROR_CODES.not_found,
        detail: 'There is no application with this id.',
      })
    }
    return staffApplicationDetail(tx, {
      found,
      auth,
      viewer: {
        id: session.user.id,
        permissions,
        journey: journeyCallerOf(request),
      },
    })
  })
  return { status: 200, body }
})
