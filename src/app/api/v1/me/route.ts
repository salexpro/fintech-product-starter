import { getMeContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(getMeContract)(
  async ({ session, roles, permissions, credentialKind }) => ({
    status: 200,
    body: {
      user: session.user,
      roles,
      permissions,
      credentialKind,
      sessionExpiresAt: session.expiresAt.toISOString(),
    },
  })
)
