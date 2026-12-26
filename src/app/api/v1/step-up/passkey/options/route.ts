import { STEP_UP_ERROR_CODES } from '~domain/step-up/policy'
import { requirePasskeys } from '~server/auth/passkey-route'
import { stepUpTarget } from '~server/auth/step-up-target'
import {
  passkeyRequestOptionsSchema,
  startPasskeyStepUpContract,
} from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'

export const POST = defineRoute(startPasskeyStepUpContract)(async ({
  auth,
  credentialKind,
  session,
  body,
  db,
  now,
}) => {
  const started = await requirePasskeys(auth, credentialKind).startStepUp(
    db,
    session,
    stepUpTarget(body.scope, body.request),
    now
  )
  if (!started) {
    throw new ApiProblem({
      status: 409,
      code: STEP_UP_ERROR_CODES.not_enrolled,
      detail: 'You have no passkey yet.',
    })
  }
  return {
    status: 200,
    body: {
      challengeId: started.challengeId,
      expiresAt: started.expiresAt.toISOString(),
      options: passkeyRequestOptionsSchema.parse(started.options),
    },
  }
})
