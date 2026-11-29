import { decideRoleChange } from '~domain/authz/role-change'
import { API_ERROR_CODES } from '~lib/api/problem'
import {
  accessOf,
  lockRoleChanges,
  rolesOf,
  setRoles,
} from '~server/authz/roles'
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
  // A write route always runs in a transaction
  const tx = db as Tx

  // One role change at a time, and a second look at the actor once it is
  // this request's turn. The permission was checked before the
  // transaction began, and another admin may have taken it away since.
  await lockRoleChanges(tx)
  const actor = await accessOf(tx, session.user.id)
  const { permission } = assignRolesContract
  if (!permission || !actor.permissions.includes(permission)) {
    throw new ApiProblem({
      status: 403,
      code: API_ERROR_CODES.forbidden,
      detail: 'Your role does not allow this.',
    })
  }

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

  const { before, after } = await setRoles(tx, {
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
