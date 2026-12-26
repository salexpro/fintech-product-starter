import type { StepUpScope } from '~domain/step-up/policy'
import type { StepUpTarget } from '~server/auth/adapter'
import { issueGrant, type StepUpGrant } from '~server/auth/step-up-grants'
import { stepUpTarget, type ApprovedRequest } from '~server/auth/step-up-target'
import type { Executor } from '~server/db/client'

const NOBODY = '00000000-0000-4000-8000-000000000000'

/** One request per scope whose code covers one, about nothing that exists. */
const REQUESTS: Partial<Record<StepUpScope, ApprovedRequest>> = {
  'withdrawal:create': { body: { amount: '1.00', fundingSourceId: 'nobody' } },
  'destination:add': {
    body: {
      label: 'Nobody',
      address: `0x${'00'.repeat(20)}`,
      details: { heldBy: 'self_hosted', recipient: 'self' },
    },
  },
  'ops:hold:release': {
    params: { holdId: NOBODY },
    body: { expectedVersion: 1, note: 'FALSE_MATCH' },
  },
  'ops:role:assign': { params: { userId: 'nobody' }, body: { roles: [] } },
  'ops:transfer:resolve': {
    params: { transferId: NOBODY },
    body: { to: 'failed', note: 'DUPLICATE', expectedVersion: 1 },
  },
  'ops:order:resolve': {
    params: { orderId: NOBODY },
    body: { note: 'BROKER_NO_FINAL_ANSWER', expectedVersion: 1 },
  },
  'ops:travel-rule:approve': {
    params: { transferId: NOBODY },
    body: { note: 'DATA_SENT_ANOTHER_WAY', expectedVersion: 1 },
  },
  'ops:approval:decide': {
    params: { approvalId: NOBODY },
    body: { expectedVersion: 1 },
  },
  'ops:limits:change': {
    params: { customerId: NOBODY },
    body: { to: 'standard', note: 'CUSTOMER_REQUEST', expectedVersion: 0 },
  },
  'ops:outbox:requeue': {
    params: { eventId: NOBODY },
    body: { note: 'FIX_RELEASED', expectedVersion: 1 },
  },
  'ops:customer:freeze': {
    params: { customerId: NOBODY },
    body: { reason: 'TAKEOVER_REPORTED', expectedVersion: 1 },
  },
  'ops:customer:unfreeze': {
    params: { customerId: NOBODY },
    body: { reason: 'CUSTOMER_IDENTIFIED', expectedVersion: 1 },
  },
  'ops:second-factor:remove': {
    params: { customerId: NOBODY },
    body: { checked: 'IN_PERSON', expectedVersion: 1 },
  },
}

/**
 * A request the route of a scope would take, for a code that has to be
 * for something when a test is not about what: one that must not let
 * another request through, or that is looked at for its audit row.
 */
export const anyRequest = (scope: StepUpScope): ApprovedRequest | undefined =>
  REQUESTS[scope]

/** What a grant is for. */
type GrantFor =
  /**
   * A scope and, where its code covers one request, that request: what the
   * path names and the body, as the route will be sent them.
   */
  | { scope: StepUpScope; request?: ApprovedRequest }
  /** The same worked out by hand, for a route that only a test has. */
  | { target: StepUpTarget }

/**
 * A grant as a verified code gives it, for tests that are about what comes
 * after the code. It is good for this person, this session and this
 * request, and for nothing else, as a real one.
 */
export async function giveGrant(
  db: Executor,
  {
    userId,
    sessionId,
    now,
    ...what
  }: {
    userId: string
    sessionId: string
    /** When the code was given: what the clock of the test says. */
    now: Date
  } & GrantFor
): Promise<StepUpGrant> {
  const target =
    'target' in what ? what.target : stepUpTarget(what.scope, what.request)
  const result = await issueGrant(db, {
    ...target,
    userId,
    sessionId,
    evidence: {
      method: 'totp',
      verifiedAt: now,
      reference: `test:${crypto.randomUUID()}`,
    },
    now,
  })
  if (!result.issued) {
    throw new Error(`No grant for ${target.scope}: ${result.reason}`)
  }
  return result.grant
}
