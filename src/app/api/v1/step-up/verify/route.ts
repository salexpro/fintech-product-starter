import { STEP_UP_ERROR_CODES } from '~domain/step-up/policy'
import { stepUpActorType } from '~server/auth/step-up-area'
import { issueGrant } from '~server/auth/step-up-grants'
import { stepUpTarget } from '~server/auth/step-up-target'
import { demoStepUpEvidence } from '~server/demo/step-up'
import { verifyStepUpContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'

const wrongPasskey =
  'That passkey could not be checked. Try again, or enter a code.'
const wrongCode = 'That code is not right. Check the app and try again.'

export const POST = defineRoute(verifyStepUpContract)(async ({
  auth,
  session,
  credentialKind,
  request,
  body,
  db,
  now,
  permissions,
  audit,
  auditNow,
}) => {
  if (credentialKind !== 'session') {
    throw new ApiProblem({
      status: 400,
      code: STEP_UP_ERROR_CODES.not_supported,
      scope: body.scope,
      detail: 'This credential cannot verify.',
    })
  }

  // Filed as staff's when the scope guards the console and the caller
  // is staff, so the audit log shows a reviewer's code checks with the
  // rest of what they did. A customer who names a console scope stays
  // a customer in the record.
  const as = stepUpActorType(body.scope, permissions)

  /** Records the refusal where the rollback cannot reach it, then answers. */
  const refuse = async (reason: string, problem: ApiProblem) => {
    await auditNow({
      as,
      action: 'auth.step_up.failed',
      entity: { type: 'user', id: session.user.id },
      severity: 'low',
      after: { scope: body.scope, method: body.method, reason },
    })
    return problem
  }

  // The body without what it is for is the proof
  const { scope, request: approved, ...proof } = body
  // Read before the proof is looked at, so that a request nobody could
  // send uses up no code and no challenge
  const target = stepUpTarget(scope, approved)
  const result = await auth.stepUp.verify(session, proof, {
    ...target,
    db,
    headers: request.headers,
    url: request.url,
    now,
  })
  if (!result.ok) {
    const problems = {
      invalid_proof:
        body.method === 'passkey'
          ? new ApiProblem({
              status: 422,
              code: STEP_UP_ERROR_CODES.failed,
              detail: wrongPasskey,
            })
          : new ApiProblem({
              status: 422,
              code: STEP_UP_ERROR_CODES.failed,
              detail: wrongCode,
              errors: [{ path: 'code', message: wrongCode }],
            }),
      not_enrolled: new ApiProblem({
        status: 409,
        code: STEP_UP_ERROR_CODES.not_enrolled,
        detail: 'Set up an authenticator app first.',
      }),
      // Not the user's fault and nothing to set up: the provider does not
      // check a factor this way. The methods route says which ways work.
      method_not_supported: new ApiProblem({
        status: 400,
        code: STEP_UP_ERROR_CODES.not_supported,
        scope: body.scope,
        detail: 'This way of verifying is not available here.',
      }),
    } satisfies Record<typeof result.reason, ApiProblem>
    throw await refuse(result.reason, problems[result.reason])
  }

  const issued = await issueGrant(db, {
    ...target,
    userId: session.user.id,
    sessionId: session.id,
    // Kept per session for a demo person in demo mode (see there)
    evidence: demoStepUpEvidence(result.evidence, session),
    now,
  })
  if (!issued.issued) {
    const detail =
      issued.reason === 'replayed'
        ? 'That code was already used. Wait for the next one.'
        : 'That verification is too old. Verify again.'
    throw await refuse(
      issued.reason,
      new ApiProblem({
        status: 422,
        code: STEP_UP_ERROR_CODES.failed,
        detail,
        errors: [{ path: 'code', message: detail }],
      })
    )
  }

  const { grant } = issued
  await audit({
    as,
    action: 'auth.step_up.verified',
    entity: { type: 'step_up_grant', id: grant.id },
    after: {
      scope: grant.scope,
      method: grant.method,
      sessionId: grant.sessionId,
      expiresAt: grant.expiresAt.toISOString(),
      singleUse: grant.singleUse,
    },
  })
  return {
    status: 200,
    body: {
      scope: grant.scope,
      method: grant.method,
      expiresAt: grant.expiresAt.toISOString(),
      singleUse: grant.singleUse,
    },
  }
})
