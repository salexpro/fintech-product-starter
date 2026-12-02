import { API_ERROR_CODES } from '~lib/api/problem'
import { auditEntryView } from '~server/audit/ops-audit'
import { getAuditEntryContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'

/** The largest id a bigint column holds. */
const MAX_ID = (1n << 63n) - 1n

export const GET = defineRoute(getAuditEntryContract)(async ({
  auth,
  db,
  params,
  session,
}) => {
  const id = BigInt(params.auditId)
  if (id > MAX_ID) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no audit row with this id.',
    })
  }
  const body = await auditEntryView(db, { id, auth, viewerId: session.user.id })
  return { status: 200, body }
})
