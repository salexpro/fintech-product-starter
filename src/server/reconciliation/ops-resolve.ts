import 'server-only'

import { and, eq } from 'drizzle-orm'

import {
  BREAK_GATE_MESSAGES,
  breakMachine,
  RECON_ERROR_CODES,
  resolveAnswer,
  type BreakGateReason,
  type ResolveReason,
} from '~domain/reconciliation'
import { isSameTour } from '~domain/demo/journeys'
import { API_ERROR_CODES } from '~lib/api/problem'
import type { AuthAdapter } from '~server/auth/adapter'
import { accessOf } from '~server/authz/roles'
import type { Tx } from '~server/db/client'
import { customers, reconBreaks, reconMatches } from '~server/db/schema'
import { otherTourProblem } from '~server/demo/journeys'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'

import { clearBreaks, recordBreak } from './match'
import {
  breakFacts,
  breakJourney,
  breakOr404,
  breakView,
  offsetLines,
  type BreakBody,
  type BreakViewer,
} from './ops-read'
import { lockSource } from './source'

export interface ResolveBreakRequest {
  breakId: string
  reason: ResolveReason
  /** For OFFSET_AT_BANK: one of the break's `offsets`. */
  offsetLineId?: string
  expectedVersion: number
  viewer: BreakViewer
  auth: AuthAdapter
  now: Date
  requestId: string
}

const CONFLICTS: readonly BreakGateReason[] = [
  RECON_ERROR_CODES.not_open,
  RECON_ERROR_CODES.reason_not_allowed,
  RECON_ERROR_CODES.no_offset,
]

function refusalOf(reason: BreakGateReason, message: string): ApiProblem {
  if (reason === 'DEMO_OTHER_TOUR') return otherTourProblem(message)
  if (reason === 'RECON_RESOLVE_NOT_PERMITTED') {
    return new ApiProblem({
      status: 403,
      code: API_ERROR_CODES.forbidden,
      detail: 'Your role does not allow this.',
    })
  }
  return new ApiProblem({
    status: CONFLICTS.includes(reason) ? 409 : 403,
    code: reason,
    detail: message,
  })
}

const invalidOffset = (message: string) =>
  new ApiProblem({
    status: 422,
    code: API_ERROR_CODES.validation_failed,
    detail: 'The request is not valid.',
    errors: [{ path: 'offsetLineId', message }],
  })

/**
 * A person ends a break, in the route's transaction:
 *
 * 1. Wait for the source, so no run matches the same lines meanwhile,
 *    and read the break under that lock. One about the person's own
 *    account does not exist to them.
 * 2. Refuse an old copy, then ask the gate with the roles read again.
 * 3. For a pair, the other line has to be one the server offers now.
 *    Both lines are matched with each other, and the break on the other
 *    one is cleared by it.
 * 4. End the break, with its transition and its audit row.
 *
 * No journal is posted, whatever the reason.
 */
export async function resolveBreakRequest(
  tx: Tx,
  input: ResolveBreakRequest
): Promise<BreakBody> {
  const { reason, offsetLineId, auth, now, requestId } = input
  await lockSource(tx)
  const row = await breakOr404(tx, input.breakId, input.viewer.id)
  assertFresh(row.version, input.expectedVersion)

  const { permissions } = await accessOf(tx, input.viewer.id)
  const viewer = { ...input.viewer, permissions }
  const [customer] = row.customerId
    ? await tx
        .select({ userId: customers.userId })
        .from(customers)
        .where(eq(customers.id, row.customerId))
    : []
  const offsets = await offsetLines(tx, row, viewer.id)
  const answer = resolveAnswer(
    {
      break: { state: row.state, ...(await breakFacts(tx, row)).facts },
      hasOffset: offsets.length > 0,
      permissions,
      actorId: viewer.id,
      customerUserId: customer?.userId ?? null,
      journey: await breakJourney(tx, row, viewer),
    },
    reason
  )
  if (!answer.allowed) throw refusalOf(answer.reason, answer.message)

  const pairs = reason === 'OFFSET_AT_BANK'
  if (pairs && !offsetLineId) throw invalidOffset('Name the line to pair with.')
  if (!pairs && offsetLineId) {
    throw invalidOffset('Only a pair of lines takes one.')
  }
  const offset = offsets.find(({ line }) => line.id === offsetLineId)
  if (pairs) {
    if (!offset) {
      throw refusalOf(
        RECON_ERROR_CODES.no_offset,
        BREAK_GATE_MESSAGES.RECON_NO_OFFSET_LINE
      )
    }
    // In the demo, the other line may be of another visitor's tour
    const journey = await breakJourney(tx, offset.break, viewer)
    if (!isSameTour(journey)) {
      throw otherTourProblem(BREAK_GATE_MESSAGES.DEMO_OTHER_TOUR)
    }
  }

  breakMachine.assertTransition(row.state, 'resolved')
  const [resolved] = await tx
    .update(reconBreaks)
    .set({
      state: 'resolved',
      reason,
      resolvedBy: viewer.id,
      endedAt: now,
      // A pair is about whoever either line is about
      ...(offset && row.customerId === null
        ? { customerId: offset.break.customerId }
        : {}),
    })
    .where(and(eq(reconBreaks.id, row.id), eq(reconBreaks.state, 'open')))
    .returning()
  await recordBreak(tx, resolved, {
    from: row.state,
    action: 'reconciliation.break.resolved',
    reason,
    actor: { type: 'operator', id: viewer.id },
    requestId,
  })
  if (offset) {
    const rule = 'paired_by_person' as const
    const [one, other] = [row.lineId!, offset.line.id]
    await tx.insert(reconMatches).values([
      { lineId: one, offsetLineId: other, rule },
      { lineId: other, offsetLineId: one, rule },
    ])
    await clearBreaks(tx, { lineIds: [other], journalIds: [] }, now)
  }
  return breakView(tx, { row: resolved, auth, viewer })
}
