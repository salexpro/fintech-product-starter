import 'server-only'

import type { AuditActorType } from '~domain/audit/types'
import { requestDigest, type ProtectedRequest } from '~domain/step-up/digest'
import {
  coversOneRequest,
  STEP_UP_ERROR_CODES,
  type StepUpScope,
} from '~domain/step-up/policy'
import { writeAudit } from '~server/audit/write'
import type { Tx } from '~server/db/client'

import type { AuthSession, CredentialKind } from './adapter'
import { redeemGrant, type StepUpGrant } from './step-up-grants'

/** No usable grant: verify, then send the request again. Answers 403. */
export class StepUpRequiredError extends Error {
  override name = 'StepUpRequiredError'
  readonly code = STEP_UP_ERROR_CODES.required

  constructor(public readonly scope: StepUpScope) {
    super(`Step-up verification is required for ${scope}`)
  }
}

/** The credential cannot show a prompt, so it can never pass. Answers 400. */
export class StepUpNotSupportedError extends Error {
  override name = 'StepUpNotSupportedError'
  readonly code = STEP_UP_ERROR_CODES.not_supported

  constructor(
    public readonly scope: StepUpScope,
    public readonly credentialKind: CredentialKind
  ) {
    super(`A ${credentialKind} credential cannot verify for ${scope}`)
  }
}

/** The grant could not be checked. Nothing gets through. Answers 503. */
export class StepUpUnavailableError extends Error {
  override name = 'StepUpUnavailableError'
  readonly code = STEP_UP_ERROR_CODES.unavailable

  constructor(
    public readonly scope: StepUpScope,
    options?: ErrorOptions
  ) {
    super(`The step-up grant for ${scope} could not be checked`, options)
  }
}

export interface StepUpGuardContext {
  /** The transaction of the write the guard protects. */
  tx: Tx
  session: AuthSession
  credentialKind: CredentialKind
  /** Whether the caller acts as a customer or as staff, for the audit row. */
  actorType: Extract<AuditActorType, 'user' | 'operator'>
  /** `off` is the kill switch. See docs/adr/0009. */
  enforcement: 'on' | 'off'
  /**
   * What is being protected, as its route read it. A grant for one request
   * has to be for this one. The operation also names it in the audit row
   * of a bypass.
   */
  request: ProtectedRequest
  requestId?: string
  now: Date
}

export type StepUpPass =
  /** A grant let the request through. */
  | { passed: 'grant'; grant: StepUpGrant }
  /** The kill switch let it through, and an audit row says so. */
  | { passed: 'bypass' }

/**
 * The server side of step-up: `requireStepUp(scope)` makes the check a
 * route runs before a protected write.
 *
 * - The only thing that passes is a grant row for this user, this
 *   session and this scope that has not expired and, if single use, has
 *   not been spent. Nothing the browser sends counts.
 * - Where the scope covers one request, the row has to hold the digest of
 *   this request, worked out here from what arrived. Another amount or
 *   another payee is another request: it is refused as if there were no
 *   grant at all.
 * - A single-use grant is spent in `tx`, the transaction of the write.
 *   If the write rolls back, the grant is not spent. If it commits, the
 *   grant is gone with it.
 * - It fails closed. An error while checking is "unavailable", never
 *   "allowed".
 * - A credential that cannot show a prompt is told so with its own
 *   error, instead of a challenge it could never answer.
 * - With enforcement off, the request passes and a critical audit row
 *   is written in the same transaction, one per request.
 */
export function requireStepUp(scope: StepUpScope) {
  return async function stepUpGuard(
    context: StepUpGuardContext
  ): Promise<StepUpPass> {
    const { tx, session, credentialKind, now } = context

    // Before the kill switch: an API key never had a way through, and
    // an outage of the second factor does not give it one.
    if (credentialKind !== 'session') {
      throw new StepUpNotSupportedError(scope, credentialKind)
    }

    if (context.enforcement === 'off') {
      await writeAudit(tx, {
        actor: { type: context.actorType, id: session.user.id },
        action: 'auth.step_up.bypassed',
        entity: { type: 'api_operation', id: context.request.operationId },
        severity: 'critical',
        trigger: 'api',
        requestId: context.requestId,
        after: { scope, sessionId: session.id, reason: 'enforcement_off' },
      })
      return { passed: 'bypass' }
    }

    let grant: StepUpGrant | null
    try {
      grant = await redeemGrant(tx, {
        userId: session.user.id,
        sessionId: session.id,
        scope,
        requestDigest: coversOneRequest(scope)
          ? requestDigest(context.request)
          : null,
        now,
      })
    } catch (error) {
      throw new StepUpUnavailableError(scope, { cause: error })
    }
    if (!grant) throw new StepUpRequiredError(scope)
    return { passed: 'grant', grant }
  }
}
