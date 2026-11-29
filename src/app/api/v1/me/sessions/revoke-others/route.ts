import { revokeOtherSessionsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const POST = defineRoute(revokeOtherSessionsContract)(async ({
  auth,
  session,
  db,
  audit,
}) => {
  const revoked = await auth.sessions.revokeOthers(db, session)
  await audit({
    action: 'auth.sessions.revoked',
    entity: { type: 'user', id: session.user.id },
    severity: 'medium',
    after: { revoked, keptSessionId: session.id },
  })
  return { status: 200, body: { revoked } }
})
