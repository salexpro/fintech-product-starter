import { listStepUpMethodsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(listStepUpMethodsContract)(
  async ({ auth, session, credentialKind }) => ({
    status: 200,
    body: {
      // A credential that cannot show a prompt has no way to verify
      methods:
        credentialKind === 'session' ? await auth.stepUp.methods(session) : [],
    },
  })
)
