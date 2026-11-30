import 'server-only'

import type { AuditActorType } from '~domain/audit/types'
import {
  assertScreeningDecision,
  assertScreeningRequest,
  type ScreeningDecision,
  type ScreeningRequest,
} from '~domain/compliance/screening'
import type { Tx } from '~server/db/client'

/** Who set the movement in motion, for whatever the check records. */
export interface ScreeningContext {
  actor: { type: AuditActorType; id?: string }
  requestId?: string
}

/** A check: looks at a request and decides. It may write through `tx`. */
export type ScreeningCheck = (
  tx: Tx,
  request: ScreeningRequest,
  context: ScreeningContext
) => Promise<ScreeningDecision>

/**
 * The check the app runs. For now it clears everything.
 *
 * The holds module supplies the real one: it applies the rules, and
 * for a movement that has to wait it creates the hold in `tx` and
 * answers with its id. That module replaces this function's body with
 * a call to its own check. Nothing else here changes, and no flow that
 * calls `screen` has to know.
 */
const check: ScreeningCheck = async () => ({ outcome: 'clear' })

let replacement: ScreeningCheck | undefined

/**
 * Asks whether a movement of money may go ahead.
 *
 * Call it in the transaction that creates or moves the subject, before
 * anything is handed to a provider. A hold is then created together
 * with the record it holds, or not at all.
 *
 * - `clear`: go on.
 * - `hold`: park the record under the hold's id and stop. When a person
 *   decides the hold, one outbox event arrives on the subject's
 *   aggregate, of the type screeningEventType(subject.type), such as
 *   `transfer.screening.decided`. Its payload, read with
 *   screeningEventPayload, has the hold's id and the resolution,
 *   `released` or `rejected`.
 *
 * A request no check could answer, and a decision no flow could act
 * on, are refused here with a ScreeningError, so a bug on either side
 * shows at the seam.
 */
export async function screen(
  tx: Tx,
  request: ScreeningRequest,
  context: ScreeningContext
): Promise<ScreeningDecision> {
  assertScreeningRequest(request)
  const decision = await (replacement ?? check)(tx, request, context)
  assertScreeningDecision(decision)
  return decision
}

/**
 * Puts another check in place of the app's, or takes it out again with
 * `undefined`. For tests: a flow's tests hold or clear what they like
 * without the holds module. The app never calls it.
 */
export function overrideScreening(next: ScreeningCheck | undefined): void {
  replacement = next
}
