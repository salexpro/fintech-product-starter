import 'server-only'

import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import { getDb } from '~server/db/client'
import { isSwitchOn } from '~server/system/switches'

/**
 * Whether the emergency stop is on, for the banner every page of the
 * console shows. A database that does not answer reads as off: the
 * pages say so on their own.
 */
export async function emergencyStopOn(): Promise<boolean> {
  try {
    return await isSwitchOn(getDb(), OUTBOX_PAUSED_SWITCH)
  } catch {
    return false
  }
}
