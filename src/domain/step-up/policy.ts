/**
 * Step-up: sensitive actions ask for a fresh second factor, even from
 * someone who is already signed in. Passing the check gives a grant for
 * one scope. The grant lives on the server and expires on its own.
 *
 * This file is the policy: which scopes exist, how long a grant for each
 * one lasts, and what it is good for.
 */
export const STEP_UP_SCOPES = [
  'withdrawal:create',
  'destination:add',
  'api_key:create',
  'api_key:rotate',
  'security:change',
  'ops:hold:release',
  'ops:role:assign',
  'ops:outbox:switch',
  'ops:transfer:resolve',
  'ops:order:resolve',
  'ops:recon:resolve',
  'ops:outbox:requeue',
  'webhook:manage',
  'passkey:add',
  'ops:travel-rule:approve',
  'ops:approval:decide',
  'ops:limits:change',
  'ops:customer:freeze',
  'ops:customer:unfreeze',
  'backup_codes:renew',
  'ops:second-factor:remove',
] as const
export type StepUpScope = (typeof STEP_UP_SCOPES)[number]

/** What one verification lets through. */
export const STEP_UP_COVERS = [
  /**
   * The one request the code was asked for, and no other: its record, its
   * amount, its payee and everything else it says. It is spent by it.
   */
  'request',
  /** The next write of its scope. It is spent by it. */
  'write',
  /** Every write of its scope, until the grant expires. */
  'window',
] as const
export type StepUpCovers = (typeof STEP_UP_COVERS)[number]

export interface StepUpRule {
  /** How long a grant lasts, counted from the moment of verification. */
  windowSeconds: number
  covers: StepUpCovers
}

/**
 * Whatever lets money out, says where it may go or gives access is about
 * one thing: one payment, one address, one hold, one person's roles. The
 * code for it is good for five minutes, and for that one thing. A code
 * for 5.00 ACUSD to one address does not send 6.00, or to another address,
 * whoever holds the session (docs/adr/0023). Approving what another person
 * asked for is about one request of theirs, and changing how much a customer
 * may move is about that customer. Putting back work that stopped can send a
 * payment on, so it is about that one event.
 *
 * Adding a passkey makes a new way to sign in and to verify, so one
 * verification covers one passkey. There is nothing to name yet. New backup
 * codes are ten ways to sign in, and are paid for the same way.
 *
 * Settings, keys, webhook endpoints and the switches of background work
 * come in groups, so one verification covers a short session of them.
 */
export const STEP_UP_POLICY: Record<StepUpScope, StepUpRule> = {
  'withdrawal:create': { windowSeconds: 300, covers: 'request' },
  'destination:add': { windowSeconds: 300, covers: 'request' },
  'api_key:create': { windowSeconds: 300, covers: 'window' },
  'api_key:rotate': { windowSeconds: 300, covers: 'window' },
  'security:change': { windowSeconds: 600, covers: 'window' },
  'ops:hold:release': { windowSeconds: 300, covers: 'request' },
  'ops:role:assign': { windowSeconds: 300, covers: 'request' },
  'ops:outbox:switch': { windowSeconds: 600, covers: 'window' },
  'ops:transfer:resolve': { windowSeconds: 300, covers: 'request' },
  'ops:order:resolve': { windowSeconds: 300, covers: 'request' },
  'ops:recon:resolve': { windowSeconds: 600, covers: 'window' },
  'ops:outbox:requeue': { windowSeconds: 300, covers: 'request' },
  'webhook:manage': { windowSeconds: 300, covers: 'window' },
  'passkey:add': { windowSeconds: 300, covers: 'write' },
  'ops:travel-rule:approve': { windowSeconds: 300, covers: 'request' },
  'ops:approval:decide': { windowSeconds: 300, covers: 'request' },
  'ops:limits:change': { windowSeconds: 300, covers: 'request' },
  'ops:customer:freeze': { windowSeconds: 300, covers: 'request' },
  'ops:customer:unfreeze': { windowSeconds: 300, covers: 'request' },
  'backup_codes:renew': { windowSeconds: 300, covers: 'write' },
  'ops:second-factor:remove': { windowSeconds: 300, covers: 'request' },
}

/** Whether a code for the scope has to say which request it is for. */
export const coversOneRequest = (scope: StepUpScope): boolean =>
  STEP_UP_POLICY[scope].covers === 'request'

/** Whether a grant for the scope is spent by the write it lets through. */
export const isSingleUse = (scope: StepUpScope): boolean =>
  STEP_UP_POLICY[scope].covers !== 'window'

/**
 * Whether a member of staff may do it in the hours after they got back into
 * their own account. Everything else that the console changes is closed to them
 * then (docs/adr/0027). Freezing an account only stops money, and whoever is
 * on call may be alone.
 */
export const isOpenInStaffHold = (scope: StepUpScope): boolean =>
  scope === 'ops:customer:freeze'

/** What the person is told they are verifying for. */
export const STEP_UP_SCOPE_LABELS: Record<StepUpScope, string> = {
  'withdrawal:create': 'send a withdrawal',
  'destination:add': 'add a withdrawal destination',
  'api_key:create': 'create an API key',
  'api_key:rotate': 'rotate an API key',
  'security:change': 'change your security settings',
  'ops:hold:release': 'release a hold',
  'ops:role:assign': 'change a role',
  'ops:outbox:switch': 'change an outbox switch',
  'ops:transfer:resolve': 'resolve a transfer',
  'ops:order:resolve': 'end an order at the broker',
  'ops:recon:resolve': 'end a reconciliation break',
  'ops:outbox:requeue': 'requeue an outbox event',
  'webhook:manage': 'set up where webhooks go',
  'passkey:add': 'add a passkey',
  'ops:travel-rule:approve': 'approve a Travel Rule record',
  'ops:approval:decide': 'approve what someone else asked for',
  'ops:limits:change': 'change the limits of a customer',
  'ops:customer:freeze': 'freeze an account',
  'ops:customer:unfreeze': 'ask to let an account go on',
  'backup_codes:renew': 'make new backup codes',
  'ops:second-factor:remove': 'ask to take a second factor away',
}

/** How a second factor can be proven. Also a CHECK on `step_up_grants`. */
export const STEP_UP_METHODS = [
  /** A code from an authenticator app. */
  'totp',
  /** A second factor the identity provider checked on its own screen. */
  'provider',
  /** A passkey, with the device checking who holds it. */
  'passkey',
] as const
export type StepUpMethod = (typeof STEP_UP_METHODS)[number]

/** The codes the API answers with when step-up stands in the way. */
export const STEP_UP_ERROR_CODES = {
  /** No usable grant for the scope. Verify, then send the request again. */
  required: 'STEP_UP_REQUIRED',
  /** The credential cannot show a prompt, so it can never verify. */
  not_supported: 'STEP_UP_NOT_SUPPORTED',
  /** The grant could not be checked. Nothing was let through. */
  unavailable: 'STEP_UP_UNAVAILABLE',
  /** The code or other proof was wrong. */
  failed: 'STEP_UP_FAILED',
  /** The person has no second factor to verify with. */
  not_enrolled: 'STEP_UP_NOT_ENROLLED',
} as const

export type StepUpErrorCode =
  (typeof STEP_UP_ERROR_CODES)[keyof typeof STEP_UP_ERROR_CODES]

export function isStepUpScope(value: unknown): value is StepUpScope {
  return (
    typeof value === 'string' &&
    (STEP_UP_SCOPES as readonly string[]).includes(value)
  )
}

export function isStepUpMethod(value: unknown): value is StepUpMethod {
  return (
    typeof value === 'string' &&
    (STEP_UP_METHODS as readonly string[]).includes(value)
  )
}

/** The moment a grant verified at `verifiedAt` stops working. */
export function grantExpiry(scope: StepUpScope, verifiedAt: Date): Date {
  return new Date(
    verifiedAt.getTime() + STEP_UP_POLICY[scope].windowSeconds * 1000
  )
}

/** The part of a stored grant the rules look at. */
export interface GrantState {
  scope: StepUpScope
  /** The digest of the request it is for (digest.ts), or null. */
  requestDigest: string | null
  expiresAt: Date
  consumedAt: Date | null
}

/**
 * Whether a grant lets a request through at `now`. A grant for one scope
 * never covers another, however close the names, and one for a request
 * never covers another request, however little differs. One that does not
 * say which request it is for covers none where it has to.
 */
export function isGrantUsable(
  grant: GrantState,
  request: { scope: StepUpScope; digest: string },
  now: Date
): boolean {
  if (grant.scope !== request.scope) return false
  if (grant.expiresAt.getTime() <= now.getTime()) return false
  if (coversOneRequest(grant.scope) && grant.requestDigest !== request.digest) {
    return false
  }
  return !(isSingleUse(grant.scope) && grant.consumedAt !== null)
}

/**
 * Whether proof from `verifiedAt` can still become a grant. Proof from a
 * provider can be minutes old by the time it arrives, and a grant counts
 * from the verification, not from when it was asked for. Proof dated in
 * the future is refused: the clock that made it cannot be trusted.
 */
export function isEvidenceFresh(
  scope: StepUpScope,
  verifiedAt: Date,
  now: Date,
  clockSkewMs = 5_000
): boolean {
  if (verifiedAt.getTime() > now.getTime() + clockSkewMs) return false
  return grantExpiry(scope, verifiedAt).getTime() > now.getTime()
}
