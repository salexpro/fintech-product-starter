import { IDEMPOTENCY_ERROR_CODES } from '~domain/idempotency/outcome'

import { isApiError, isStaleRecord } from './errors'

/**
 * A write to a record a person acted on can be refused with a 409 for
 * two reasons that call for different answers (see "A stale row is not
 * a business refusal" in docs/api.md):
 *
 * - **Stale copy.** The person was looking at an old version. Load the
 *   record again, tell them it changed while they were looking, and
 *   keep their place, so they can look and decide again.
 * - **Business rule.** The record does not allow the action, such as a
 *   hold that was decided already. Show the reason that came with the
 *   code. Loading again does not change the answer, and the request is
 *   never sent again by itself. The one exception is LEDGER_AHEAD: a
 *   minute later the record may show what an earlier decision did, and
 *   if not, making that decision again helps. Its message says so.
 *
 * Neither is sent again on its own. Sending again is the person's
 * choice, after they have seen what changed.
 */
export type WriteConflict =
  | { kind: 'stale'; message: string }
  | { kind: 'business'; code: string; message: string }

/** What a person is told when their copy was old. */
export const STALE_COPY_MESSAGE =
  'This changed while you were looking at it. The latest version is shown now. Check it, then decide again.'

/**
 * The 409s of an idempotency key. They are about the key and the
 * request, not about the record, so they are neither kind above.
 */
const KEY_CODES: ReadonlySet<string> = new Set(
  Object.values(IDEMPOTENCY_ERROR_CODES)
)

/**
 * Sorts a failed write into a stale copy or a business rule. Null for
 * any other failure, which the caller shows as it shows any error.
 */
export function writeConflictOf(
  error: unknown,
  options: { staleMessage?: string } = {}
): WriteConflict | null {
  if (isStaleRecord(error)) {
    return {
      kind: 'stale',
      message: options.staleMessage ?? STALE_COPY_MESSAGE,
    }
  }
  if (!isApiError(error) || error.status !== 409) return null
  if (KEY_CODES.has(error.code)) return null
  return { kind: 'business', code: error.code, message: error.message }
}

export interface WriteConflictHandlers {
  /** Loads the record again. Called for a stale copy, and awaited. */
  refetch: () => Promise<unknown>
  /** Says what happened, in words for the person. */
  tell: (conflict: WriteConflict) => void
  staleMessage?: string
}

/**
 * Handles a failed write for a screen that shows one record: on a stale
 * copy the record is loaded again before the person is told, so the
 * message and the fresh record arrive together. A business rule is
 * told as it is. Returns the conflict, or null when the failure was
 * neither, for the caller to handle.
 */
export async function handleWriteConflict(
  error: unknown,
  { refetch, tell, staleMessage }: WriteConflictHandlers
): Promise<WriteConflict | null> {
  const conflict = writeConflictOf(error, { staleMessage })
  if (conflict === null) return null
  if (conflict.kind === 'stale') await refetch()
  tell(conflict)
  return conflict
}
