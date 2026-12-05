import 'server-only'

import { eq, inArray, sql } from 'drizzle-orm'
import type { z } from 'zod'

import { pausedHandlerOf } from '~domain/outbox/events'
import {
  knownSwitchKeys,
  outboxSwitchGate,
  switchNoteFits,
  type OutboxSwitchNote,
} from '~domain/outbox/ops-gate'
import { API_ERROR_CODES } from '~lib/api/problem'
import type { AuthAdapter } from '~server/auth/adapter'
import { accessOf } from '~server/authz/roles'
import type { Executor, Tx } from '~server/db/client'
import { systemSwitches } from '~server/db/schema'
import type { outboxSwitchSchema } from '~server/http/contracts/ops-system'
import { claimDemoSwitchTurnOn } from '~server/demo/switches'
import { assertFresh } from '~server/http/fresh'
import { ApiProblem } from '~server/http/problem'
import { setSwitch } from '~server/system/switches'

import { outboxHandlers, type HandlerRegistry } from './handlers'
import { namesOf, outboxRefusal, type OpsViewer } from './ops-shared'

/**
 * The switches of background work as the ops console reads and sets
 * them, for the routes under /api/ops/v1/switches. Writing a switch is
 * setSwitch's job: this adds the shape the API sends, the version
 * check and the gate.
 */

export type OutboxSwitchBody = z.input<typeof outboxSwitchSchema>

type SwitchRow = typeof systemSwitches.$inferSelect

/** The switches the code knows, the emergency stop first. */
export function switchKeysOf(registry: HandlerRegistry = outboxHandlers) {
  return knownSwitchKeys([...registry.types()].sort())
}

/** What a switch is, in words, from its key. */
function describeSwitch(key: string) {
  const type = pausedHandlerOf(key)
  if (type === null) {
    return {
      kind: 'emergency_stop' as const,
      eventType: null,
      label: 'Emergency stop',
      stops:
        'Every outbox drain and every sweeper, on every instance. Events are still appended, and they run in order once it is off. The daily clean-up still runs.',
    }
  }
  return {
    kind: 'handler' as const,
    eventType: type,
    label: type,
    stops: `Events of type ${type}. They wait in order, and the events behind them on the same record wait too. Other types still run.`,
  }
}

function switchBody(
  key: string,
  row: SwitchRow | undefined,
  names: Map<string, string | null>,
  viewer: OpsViewer,
  knownKeys: readonly string[]
): OutboxSwitchBody {
  return {
    key,
    ...describeSwitch(key),
    on: row?.value ?? false,
    changedBy: row
      ? { id: row.updatedBy, name: names.get(row.updatedBy) ?? null }
      : null,
    changedAt: row?.updatedAt.toISOString() ?? null,
    // A switch nobody has set has no row yet
    version: row?.version ?? 0,
    actions: outboxSwitchGate({
      key,
      knownKeys,
      permissions: viewer.permissions,
    }),
  }
}

/** Every switch the code knows, with its state and who set it last. */
export async function listSwitches(
  db: Executor,
  input: { viewer: OpsViewer; auth: AuthAdapter; registry?: HandlerRegistry }
): Promise<OutboxSwitchBody[]> {
  const keys = switchKeysOf(input.registry)
  const rows = await db
    .select()
    .from(systemSwitches)
    .where(inArray(systemSwitches.key, keys))
  const byKey = new Map(rows.map((row) => [row.key, row]))
  const names = await namesOf(
    db,
    input.auth,
    rows.map((row) => row.updatedBy)
  )
  return keys.map((key) =>
    switchBody(key, byKey.get(key), names, input.viewer, keys)
  )
}

export interface SetSwitchRequest {
  key: string
  value: boolean
  note: OutboxSwitchNote
  expectedVersion: number
  viewer: OpsViewer
  auth: AuthAdapter
  requestId: string
  /** The time of the request, as the route reads it. */
  now: Date
  registry?: HandlerRegistry
}

/**
 * A person setting a switch, as the route takes it, in the route's
 * transaction:
 *
 * 1. Wait for any other change to the same switch. A switch nobody has
 *    set has no row to lock, so the lock is an advisory one on its key,
 *    for the length of the transaction.
 * 2. A key the code does not know is 404, whatever the version.
 * 3. Compare the version the person looked at: 0 for a switch nobody
 *    has set. An old copy is 409 STALE_RECORD.
 * 4. Ask the gate, with the person's roles read again in this
 *    transaction.
 * 5. Check that the note fits turning the switch on or off
 *    (OUTBOX_SWITCH_NOTES_FOR). A note that does not is a request that
 *    is not valid, 422, as for a transfer.
 * 6. In demo mode, refuse turning on a switch that is on, or that was
 *    turned on less than an hour ago (claimDemoSwitchTurnOn).
 * 7. setSwitch writes the switch and an audit row at high severity,
 *    with the note, in this transaction.
 */
export async function setSwitchRequest(
  tx: Tx,
  input: SetSwitchRequest
): Promise<OutboxSwitchBody> {
  const knownKeys = switchKeysOf(input.registry)
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`system_switch:${input.key}`}, 0))`
  )
  const [row] = await tx
    .select()
    .from(systemSwitches)
    .where(eq(systemSwitches.key, input.key))
    .for('update')

  const { permissions } = await accessOf(tx, input.viewer.id)
  const viewer = { id: input.viewer.id, permissions }
  const answer = outboxSwitchGate({
    key: input.key,
    knownKeys,
    permissions,
  }).set
  if (!answer.allowed && answer.reason === 'OUTBOX_SWITCH_UNKNOWN') {
    throw outboxRefusal(answer)
  }
  assertFresh(row?.version ?? 0, input.expectedVersion)
  if (!answer.allowed) throw outboxRefusal(answer)
  if (!switchNoteFits(input.note, input.value)) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: 'The request is not valid.',
      errors: [
        {
          path: 'note',
          message: `This note does not fit turning the switch ${input.value ? 'on' : 'off'}.`,
        },
      ],
    })
  }

  await claimDemoSwitchTurnOn(tx, {
    key: input.key,
    value: input.value,
    isOn: row?.value ?? false,
    now: input.now,
  })

  await setSwitch(tx, {
    key: input.key,
    value: input.value,
    actor: { type: 'operator', id: viewer.id },
    trigger: 'api',
    requestId: input.requestId,
    note: input.note,
  })

  const [set] = await tx
    .select()
    .from(systemSwitches)
    .where(eq(systemSwitches.key, input.key))
  const names = await namesOf(tx, input.auth, [set.updatedBy])
  return switchBody(input.key, set, names, viewer, knownKeys)
}
