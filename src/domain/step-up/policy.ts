/**
 * Step-up: sensitive actions ask for a fresh second factor, even from
 * someone who is already signed in. Passing the check gives a grant for
 * one scope. The grant lives on the server and expires on its own.
 *
 * This file is the policy: which scopes exist, how long a grant for each
 * one lasts, and whether it can be used once or many times.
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
] as const
export type StepUpScope = (typeof STEP_UP_SCOPES)[number]

export interface StepUpRule {
  /** How long a grant lasts, counted from the moment of verification. */
  windowSeconds: number
  /**
   * A single-use grant covers one write and is spent by it. Otherwise
   * the grant covers every write in its scope until it expires.
   */
  singleUse: boolean
}

/**
 * Moving money out gets the tightest rule: five minutes and one use, so
 * every withdrawal has its own verification. The ops actions that move
 * or return money outside a flow, resolving a parked transfer and
 * ending an order at the broker, get the same rule, and so does
 * approving what another person asked for. Settings and the
 * other ops actions come in groups, so one verification covers a short
 * session of them. Adding a webhook endpoint, or a new secret for one,
 * decides where facts about money are sent, so it asks for a code too.
 * Adding a passkey makes a new way to sign in and to verify, so one
 * verification covers one passkey.
 */
export const STEP_UP_POLICY: Record<StepUpScope, StepUpRule> = {
  'withdrawal:create': { windowSeconds: 300, singleUse: true },
  'destination:add': { windowSeconds: 300, singleUse: false },
  'api_key:create': { windowSeconds: 300, singleUse: false },
  'api_key:rotate': { windowSeconds: 300, singleUse: false },
  'security:change': { windowSeconds: 600, singleUse: false },
  'ops:hold:release': { windowSeconds: 600, singleUse: false },
  'ops:role:assign': { windowSeconds: 600, singleUse: false },
  'ops:outbox:switch': { windowSeconds: 600, singleUse: false },
  'ops:transfer:resolve': { windowSeconds: 300, singleUse: true },
  'ops:order:resolve': { windowSeconds: 300, singleUse: true },
  'ops:recon:resolve': { windowSeconds: 600, singleUse: false },
  'ops:outbox:requeue': { windowSeconds: 600, singleUse: false },
  'webhook:manage': { windowSeconds: 300, singleUse: false },
  'passkey:add': { windowSeconds: 300, singleUse: true },
  'ops:travel-rule:approve': { windowSeconds: 600, singleUse: false },
  'ops:approval:decide': { windowSeconds: 300, singleUse: true },
}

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
  expiresAt: Date
  singleUse: boolean
  consumedAt: Date | null
}

/**
 * Whether a grant lets a request for `scope` through at `now`. A grant
 * for one scope never covers another, however close the names.
 */
export function isGrantUsable(
  grant: GrantState,
  scope: StepUpScope,
  now: Date
): boolean {
  if (grant.scope !== scope) return false
  if (grant.expiresAt.getTime() <= now.getTime()) return false
  return !(grant.singleUse && grant.consumedAt !== null)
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
