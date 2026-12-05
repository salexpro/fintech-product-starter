import type { Tx } from '~server/db/client'
import { setOutboxSwitchContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { setSwitchRequest } from '~server/outbox/ops-switches'
import { kickBackgroundWork } from '~server/work/kick'

/**
 * A key holds a colon, as in outbox_handler_paused:order.created, which
 * a client may send encoded. No key holds a percent sign, so one there
 * is an escape.
 */
function keyOf(param: string): string {
  if (!param.includes('%')) return param
  try {
    return decodeURIComponent(param)
  } catch {
    return param
  }
}

export const PUT = defineRoute(setOutboxSwitchContract)(async ({
  auth,
  body,
  db,
  now,
  params,
  permissions,
  requestId,
  session,
}) => {
  const key = keyOf(params.key)
  // A write route always runs in a transaction
  const set = await setSwitchRequest(db as Tx, {
    key,
    value: body.value,
    note: body.note,
    expectedVersion: body.expectedVersion,
    viewer: { id: session.user.id, permissions },
    auth,
    requestId,
    now,
  })
  // Turned off, the work that waited can go on at once
  if (!set.on) kickBackgroundWork()
  return { status: 200, body: set }
})
