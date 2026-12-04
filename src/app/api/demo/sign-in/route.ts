import { personaByKey, type Persona } from '~domain/demo/personas'
import { DEMO_ERROR_CODES } from '~domain/demo/visitors'
import { API_ERROR_CODES } from '~lib/api/problem'
import { storedTotpSecretIs } from '~server/auth/better-auth/provision'
import { personaAuthenticatorReadable } from '~server/demo/authenticator-key'
import { demoOnly } from '~server/demo/route-guard'
import { refuseStrangers } from '~server/demo/strangers'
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
 * Signing in as the persona did not work. Logged for whoever runs the
 * demo, and refused in plain words: for a few minutes when Better Auth
 * is only holding the person back for a while, and until the nightly
 * reset when the person is not as the demo set them up.
 */
function unavailable(
  persona: Persona,
  reason: string,
  requestId: string,
  kind: 'refused' | 'busy' = 'refused'
): ApiProblem {
  console.error(
    JSON.stringify({
      event: 'demo.persona.unavailable',
      persona: persona.key,
      reason,
      requestId,
    })
  )
  if (kind === 'busy') {
    return new ApiProblem({
      status: 429,
      code: DEMO_ERROR_CODES.persona_busy,
      detail: `Signing in as ${persona.name} is paused. Try again in a few minutes, or pick someone else.`,
      retryAfterSeconds: 300,
    })
  }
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
      // A database that serves other people is not the demo's
      await refuseStrangers(db)
      if (user.twoFactorEnabled !== persona.authenticator) {
        throw unavailable(persona, 'their second factor changed', requestId)
      }

      // The new session first. The visitor's own ends only once it
      // exists, so a refusal leaves them as they were.
      const betterAuth = demoAuth()
      let sessionCookie: string
      try {
        ;({ sessionCookie } = await signInAsPersona(
          betterAuth,
          persona,
          request.headers
        ))
      } catch (error) {
        if (error instanceof SignInRefusedError) {
          throw unavailable(persona, error.reason, requestId, error.kind)
        }
        // An authenticator this deployment's key cannot read, as right
        // after AUTH_SECRET was replaced, fails inside Better Auth as an
        // error and not as a refusal. The next reset through the route
        // writes it again with this key, so until then it is a refusal.
        if (
          persona.authenticator &&
          !(await personaAuthenticatorReadable(
            db,
            persona,
            (stored, expected) =>
              storedTotpSecretIs(betterAuth, stored, expected)
          ))
        ) {
          throw unavailable(
            persona,
            'their authenticator was written with another AUTH_SECRET',
            requestId
          )
        }
        throw error
      }
      await endSessionOf(betterAuth, request.headers)
      return {
        status: 200,
        body: { persona: persona.key, name: persona.name },
        headers: { 'set-cookie': sessionCookie },
      }
    }
  )
)
