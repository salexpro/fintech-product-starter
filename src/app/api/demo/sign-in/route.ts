import { personaByKey, type Persona } from '~domain/demo/personas'
import { DEMO_ERROR_CODES } from '~domain/demo/visitors'
import { API_ERROR_CODES } from '~lib/api/problem'
import { storedTotpSecretIs } from '~server/auth/better-auth/provision'
import { personaAuthenticatorReadable } from '~server/demo/authenticator-key'
import { demoOnly, givesJourney } from '~server/demo/route-guard'
import { refuseStrangers } from '~server/demo/strangers'
import { tryTopUp } from '~server/demo/top-up'
import {
  demoAuth,
  endSessionSoon,
  signInAsPersona,
  SignInRefusedError,
} from '~server/demo/sign-in'
import { signInAsPersonaContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import { getRouteRuntime } from '~server/http/runtime'

/**
 * Signing in as the persona did not work. Logged for whoever runs the
 * demo, and refused in plain words until the nightly reset, since the
 * person is not as the demo set them up.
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
  givesJourney(
    defineRoute(signInAsPersonaContract)(
      async ({ request, requestId, now, body, auth, db }) => {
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
        const betterAuth = demoAuth()
        // The codes the demo shows must pass their step-up. An
        // authenticator this deployment's key cannot read, as right after
        // AUTH_SECRET was replaced, or one the demo did not give them, is
        // refused until the next reset through the route writes it again.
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
            'their authenticator is not the one the demo gave them, under this AUTH_SECRET',
            requestId
          )
        }

        // The new session first. The visitor's own ends only once it
        // exists, so a refusal leaves them as they were.
        let sessionCookie: string
        try {
          ;({ sessionCookie } = await signInAsPersona(
            betterAuth,
            persona,
            request.headers
          ))
        } catch (error) {
          if (error instanceof SignInRefusedError) {
            throw unavailable(persona, error.reason, requestId)
          }
          throw error
        }
        await endSessionSoon(betterAuth, request.headers)
        // On a transaction of its own, which has committed before the
        // first page reads the balance
        await tryTopUp(getRouteRuntime().db, persona, requestId)
        return {
          status: 200,
          body: {
            persona: persona.key,
            name: persona.name,
            signedInAt: now.toISOString(),
          },
          headers: { 'set-cookie': sessionCookie },
        }
      }
    )
  )
)
