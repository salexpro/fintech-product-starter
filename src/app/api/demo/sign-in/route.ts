import { personaByKey } from '~domain/demo/personas'
import { API_ERROR_CODES } from '~lib/api/problem'
import { demoOnly } from '~server/demo/route-guard'
import { demoAuth, endSessionOf, signInAsPersona } from '~server/demo/sign-in'
import { signInAsPersonaContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'

export const POST = demoOnly(
  defineRoute(signInAsPersonaContract)(async ({ request, body, auth, db }) => {
    // The contract let through a known key only
    const persona = personaByKey(body.persona)!
    if (!(await auth.users.find(db, persona.id))) {
      throw new ApiProblem({
        status: 503,
        code: API_ERROR_CODES.service_unavailable,
        detail: 'The demo is being set up again. Try in a minute.',
        retryAfterSeconds: 30,
      })
    }

    const betterAuth = demoAuth()
    await endSessionOf(betterAuth, request.headers)
    const { sessionCookie } = await signInAsPersona(
      betterAuth,
      persona,
      request.headers
    )
    return {
      status: 200,
      body: { persona: persona.key, name: persona.name },
      headers: { 'set-cookie': sessionCookie },
    }
  })
)
