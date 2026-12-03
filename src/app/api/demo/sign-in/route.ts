import { personaByKey, type Persona } from '~domain/demo/personas'
import { DEMO_ERROR_CODES } from '~domain/demo/visitors'
import { API_ERROR_CODES } from '~lib/api/problem'
import { demoOnly } from '~server/demo/route-guard'
import {
  demoAuth,
  endSessionOf,
  signInAsPersona,
  SignInRefusedError,
} from '~server/demo/sign-in'
import { signInAsPersonaContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'

/**
 * The persona is not as the demo set them up, so signing in as them
 * would not work, or would not be them. Logged for whoever runs the
 * demo, and refused in plain words until the nightly reset.
 */
function unavailable(
  persona: Persona,
  reason: string,
  requestId: string
): ApiProblem {
  console.error(
    JSON.stringify({
      event: 'demo.persona.unavailable',
      persona: persona.key,
      reason,
      requestId,
    })
  )
  return new ApiProblem({
    status: 409,
    code: DEMO_ERROR_CODES.persona_unavailable,
    detail: `${persona.name} is not available until the demo starts fresh. Pick someone else.`,
  })
}

export const POST = demoOnly(
  defineRoute(signInAsPersonaContract)(
    async ({ request, requestId, body, auth, db }) => {
      // The contract let through a known key only
      const persona = personaByKey(body.persona)!
      const user = await auth.users.find(db, persona.id)
      if (!user) {
        throw new ApiProblem({
          status: 503,
          code: API_ERROR_CODES.service_unavailable,
          detail: 'The demo is being set up again. Try in a minute.',
          retryAfterSeconds: 30,
        })
      }
      // Checked before the visitor's own session ends, so a refusal
      // leaves them where they were
      if (user.twoFactorEnabled !== persona.authenticator) {
        throw unavailable(persona, 'their second factor changed', requestId)
      }

      const betterAuth = demoAuth()
      await endSessionOf(betterAuth, request.headers)
      try {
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
      } catch (error) {
        if (error instanceof SignInRefusedError) {
          throw unavailable(persona, error.reason, requestId)
        }
        throw error
      }
    }
  )
)
