import 'server-only'

import type { AuditActorType } from '~domain/audit/types'
import {
  assertScreeningDecision,
  assertScreeningRequest,
  type ScreeningDecision,
  type ScreeningRequest,
} from '~domain/compliance/screening'
import type { Tx } from '~server/db/client'

import { checkScreening } from './check'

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
 * The check the app runs: the one of the holds module, in ./check.ts.
 * It applies the house rules and asks the screening provider, and for a
 * movement that has to wait it opens the hold in `tx` and answers with
 * its id. No flow that calls `screen` has to know how.
 */
const check: ScreeningCheck = (tx, request, context) =>
  checkScreening(tx, request, context)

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
 * It is safe to call again for the same subject, as a retried outbox
 * event does. A subject with an open hold gets that hold back, and no
 * second one is opened. A subject whose hold was released is clear. A
 * subject whose hold was rejected stays held under that hold: the
 * `rejected` event is what moves its flow.
 *
 * It throws when the screening provider could not answer and another
 * try may help. Let that reach the outbox, which rolls the handler
 * back and runs the event again later. Nothing is ever cleared because
 * the provider was down.
 *
 * `request.customerId` is the id of a customer record: a hold points
 * at it with a foreign key.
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
