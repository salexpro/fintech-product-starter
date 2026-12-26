import { grantNeedsSecondPerson } from '~domain/approvals/policy'
import { normalizeRoles } from '~domain/authz/roles'
import { fileApproval } from '~server/approvals/store'
import { checkRoleChange, executeRoleChange } from '~server/authz/role-change'
import { lockRoleChanges } from '~server/authz/roles'
import type { Tx } from '~server/db/client'
import { assignRolesContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { staleRecord } from '~server/http/fresh'
import { getRouteRuntime } from '~server/http/runtime'

export const POST = defineRoute(assignRolesContract)(async ({
  auth,
  session,
  params,
  body,
  db,
  now,
  requestId,
}) => {
  // A write route always runs in a transaction
  const tx = db as Tx

  // One role change at a time, then the checks, once it is this
  // request's turn
  await lockRoleChanges(tx)
  const change = {
    actorId: session.user.id,
    targetId: params.userId,
    roles: body.roles,
  }
  const { current, added } = await checkRoleChange(tx, { ...change, auth })
  // The whole set is replaced. Somebody else may have changed it since the
  // page was loaded, and what they took away must not come back
  if (body.expectedRoles && body.expectedRoles.join() !== current.join()) {
    throw staleRecord()
  }

  // Giving a role that can act needs a second person, while the setting
  // is on. The whole change waits, and the roles stay as they are
  if (grantNeedsSecondPerson(getRouteRuntime().secondApprovalFrom, added)) {
    const { id } = await fileApproval(tx, {
      ask: {
        action: 'role.grant',
        payload: { before: current, after: normalizeRoles(body.roles) },
      },
      subject: {
        id: params.userId,
        version: null,
        aboutUserId: params.userId,
        money: null,
      },
      requestedBy: session.user.id,
      now,
      requestId,
    })
    return {
      status: 202,
      body: { userId: params.userId, roles: current, approvalId: id },
    }
  }

  const roles = await executeRoleChange(tx, { ...change, requestId })
  return {
    status: 200,
    body: { userId: params.userId, roles, approvalId: null },
  }
})
