import type { TransferState } from './states'

/**
 * The order of a list of transfers in the ops console, which the server
 * sorts by and the screen names.
 *
 * - `parked_first`: the parked queue, by when each was last parked, the
 *   one that has waited longest on top.
 * - `newest`: every other list, a record of what happened, by when each
 *   was made, the newest on top.
 */
export type OpsListOrder = 'parked_first' | 'newest'

export function opsListOrderOf(state: TransferState | undefined): OpsListOrder {
  return state === 'parked' ? 'parked_first' : 'newest'
}
