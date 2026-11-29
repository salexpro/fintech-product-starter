import { getMeContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { meOf } from '~server/pages/access'

export const GET = defineRoute(getMeContract)(
  async ({
    session,
    roles,
    permissions,
    credentialKind,
    stepUpEnforcement,
  }) => ({
    status: 200,
    body: meOf(
      { session, roles, permissions, credentialKind },
      stepUpEnforcement
    ),
  })
)
