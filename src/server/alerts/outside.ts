import 'server-only'

import type { Db } from '~server/db/client'
import { alertWatch } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'
import { sendWebhook } from '~server/integrations/send'

import { proveLedger } from './proof'
import { canTell } from './send'

/**
 * The end of a scheduled run of background work: notes that the schedule
 * works, adds up the ledger when that is due, and calls the watcher
 * outside.
 *
 * Nothing in here can say that the app itself is down, that its schedule
 * has stopped or that its messages get lost. So a service outside expects
 * a call after every scheduled run, and tells somebody when they stop. The
 * call is left out on purpose when the watch failed, or when a message has
 * not got out for a while. Then the silence tells what the app cannot.
 */
export async function endScheduledRun(
  db: Db,
  input: { now: Date; isWatchWell: boolean },
  call: typeof sendWebhook = sendWebhook
): Promise<void> {
  const { now, isWatchWell } = input
  const note = (values: Partial<typeof alertWatch.$inferInsert>) =>
    db.update(alertWatch).set(values)
  await note({ scheduledRunAt: now })
  await proveLedger(db, now)

  const url = getRouteRuntime().heartbeatUrl
  if (!url || !isWatchWell || !(await canTell(db, now))) return
  const { outcome, statusCode } = await call({ url, headers: {}, body: '' })
  if (outcome === 'delivered') {
    await note({ heartbeatAt: now })
    return
  }
  // Not tried again: the next run calls. The address is a secret, and
  // stays out of the log
  console.error(
    JSON.stringify({ event: 'alerts.heartbeat.failed', outcome, statusCode })
  )
}
