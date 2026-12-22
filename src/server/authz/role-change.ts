import 'server-only'

import type { ApprovedRequest } from '~domain/approvals/request'
import { decideRoleChange } from '~domain/authz/role-change'
import type { Role } from '~domain/authz/roles'
import type { Permission } from '~domain/authz/permissions'
import { API_ERROR_CODES } from '~lib/api/problem'
import { endOutdatedRoleRequest } from '~server/approvals/store'
import { writeAudit } from '~server/audit/write'
import type { AuthAdapter } from '~server/auth/adapter'
import type { Tx } from '~server/db/client'
import { ApiProblem } from '~server/http/problem'
import { getRouteRuntime } from '~server/http/runtime'

import { accessOf, rolesOf, setRoles } from './roles'

/**
 * A change of someone's roles from the ops console. Take
 * lockRoleChanges first: both the check and the change read roles that
 * nobody else may change in between.
 */
export const ROLE_CHANGE_PERMISSION = 'ops:roles:assign' satisfies Permission

/**
 * Every check of a role change, with a second look at the person who
 * makes it. Their permission was checked before the transaction began,
 * and another admin may have taken it away since.
 */
export async function checkRoleChange(
  tx: Tx,
  input: {
    actorId: string
    targetId: string
    roles: readonly Role[]
    auth: AuthAdapter
  }
): Promise<{ current: Role[]; added: Role[] }> {
  const actor = await accessOf(tx, input.actorId)
  if (!actor.permissions.includes(ROLE_CHANGE_PERMISSION)) {
    throw new ApiProblem({
      status: 403,
      code: API_ERROR_CODES.forbidden,
      detail: 'Your role does not allow this.',
    })
  }

  const target = await input.auth.users.find(tx, input.targetId)
  if (!target) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no user with this id.',
    })
  }

  const current = await rolesOf(tx, target.id)
  const decision = decideRoleChange({
    actorId: input.actorId,
    targetId: target.id,
    current,
    next: input.roles,
  })
  if (!decision.allowed) {
    throw new ApiProblem({
      status: 409,
      code: decision.code,
      detail: decision.reason,
    })
  }
  return { current, added: decision.added }
}

/** Sets the roles that passed checkRoleChange, with an audit row. */
export async function executeRoleChange(
  tx: Tx,
  input: {
    actorId: string
    targetId: string
    roles: readonly Role[]
    requestId: string
    /** The request this carries out, when a second person approved it. */
    approved?: ApprovedRequest
  }
): Promise<Role[]> {
  const { before, after } = await setRoles(tx, {
    userId: input.targetId,
    roles: input.roles,
    grantedBy: input.actorId,
  })
  await writeAudit(tx, {
    actor: { type: 'operator', id: input.actorId },
    action: 'authz.roles.changed',
    entity: { type: 'user', id: input.targetId },
    severity: 'high',
    trigger: 'api',
    requestId: input.requestId,
    before: { roles: before },
    after: { roles: after, ...input.approved },
  })
  // A request made for the roles from before ends here. Left waiting, it
  // would be good again if they ever came back
  if (before.join() !== after.join()) {
    await endOutdatedRoleRequest(tx, {
      userId: input.targetId,
      except: input.approved?.approvalId,
      now: getRouteRuntime().now(),
      requestId: input.requestId,
    })
  }
  return after
}
