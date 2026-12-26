import { API_ERROR_CODES } from '~lib/api/problem'
import {
  authenticatorPersonaOf,
  readAuthenticator,
} from '~server/demo/authenticator'
import { demoOnly } from '~server/demo/route-guard'
import { isDemoCodeUsed } from '~server/demo/step-up'
import { getDemoAuthenticatorContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'

export const GET = demoOnly(
  defineRoute(getDemoAuthenticatorContract)(async ({ session, db, now }) => {
    const persona = authenticatorPersonaOf(session.user)
    if (!persona) {
      throw new ApiProblem({
        status: 404,
        code: API_ERROR_CODES.not_found,
        detail: 'Only a demo person with an authenticator app has one here.',
      })
    }
    return {
      status: 200,
      body: {
        ...(await readAuthenticator(persona, now)),
        used: await isDemoCodeUsed(db, session, now),
      },
    }
  })
)
