import { decideRoleChange } from '~domain/authz/role-change'
import { API_ERROR_CODES } from '~lib/api/problem'
import { rolesOf, setRoles } from '~server/authz/roles'
import type { Tx } from '~server/db/client'
import { assignRolesContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'

export const POST = defineRoute(assignRolesContract)(async ({
  auth,
  session,
  params,
  body,
  db,
  audit,
}) => {
  const target = await auth.users.find(db, params.userId)
  if (!target) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no user with this id.',
    })
  }

  const decision = decideRoleChange({
    actorId: session.user.id,
    targetId: target.id,
    current: await rolesOf(db, target.id),
    next: body.roles,
  })
  if (!decision.allowed) {
    throw new ApiProblem({
      status: 409,
      code: decision.code,
      detail: decision.reason,
    })
  }

  // A write route always runs in a transaction
  const { before, after } = await setRoles(db as Tx, {
    userId: target.id,
    roles: body.roles,
    grantedBy: session.user.id,
  })
  await audit({
    action: 'authz.roles.changed',
    entity: { type: 'user', id: target.id },
    severity: 'high',
    before: { roles: before },
    after: { roles: after },
  })
  return { status: 200, body: { userId: target.id, roles: after } }
})
