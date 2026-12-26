import { PASSKEY_ERROR_CODES } from '~domain/passkeys/passkey'
import { STEP_UP_ERROR_CODES } from '~domain/step-up/policy'
import {
  passkeyLimitReached,
  requirePasskeys,
} from '~server/auth/passkey-route'
import {
  passkeyCreationOptionsSchema,
  startPasskeyEnrolmentContract,
} from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'

export const POST = defineRoute(startPasskeyEnrolmentContract)(async ({
  auth,
  credentialKind,
  session,
  stepUpEnforcement,
  db,
  now,
}) => {
  const passkeys = requirePasskeys(auth, credentialKind)
  // With the kill switch on, the guard let this request through with no
  // code. A passkey added now would still work once the switch is off
  // again, so nothing is added.
  if (stepUpEnforcement !== 'on') {
    throw new ApiProblem({
      status: 409,
      code: PASSKEY_ERROR_CODES.enrolment_off,
      detail:
        'Passkeys cannot be added while verification is switched off. Try again later.',
    })
  }
  const started = await passkeys.startEnrolment(db, session, now)
  if (!started.ok) {
    throw started.reason === 'limit_reached'
      ? passkeyLimitReached()
      : new ApiProblem({
          status: 409,
          code: STEP_UP_ERROR_CODES.not_enrolled,
          detail: 'Set up an authenticator app first.',
        })
  }
  return {
    status: 200,
    body: {
      challengeId: started.challengeId,
      expiresAt: started.expiresAt.toISOString(),
      options: passkeyCreationOptionsSchema.parse(started.options),
    },
  }
})
