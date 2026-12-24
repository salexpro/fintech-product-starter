import 'server-only'

import { eq, inArray } from 'drizzle-orm'

import type { AuditActorType, AuditTrigger } from '~domain/audit/types'
import { writeAudit } from '~server/audit/write'
import type { Executor } from '~server/db/client'
import { systemSwitches } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'

/** Whether a switch is on. A switch nobody has set is off. */
export async function isSwitchOn(db: Executor, key: string): Promise<boolean> {
  const [row] = await db
    .select({ value: systemSwitches.value })
    .from(systemSwitches)
    .where(eq(systemSwitches.key, key))
  return row?.value ?? false
}

/** The keys among `keys` that are on. */
export async function switchesOn(
  db: Executor,
  keys: readonly string[]
): Promise<Set<string>> {
  if (keys.length === 0) return new Set()
  const rows = await db
    .select({ key: systemSwitches.key, value: systemSwitches.value })
    .from(systemSwitches)
    .where(inArray(systemSwitches.key, [...keys]))
  return new Set(rows.filter((row) => row.value).map((row) => row.key))
}

export interface SetSwitchInput {
  key: string
  value: boolean
  actor: { type: AuditActorType; id: string }
  trigger?: AuditTrigger
  requestId?: string
  /** Why, as a code from a fixed list, such as OUTBOX_SWITCH_NOTES. */
  note?: string
}

/**
 * Turns a switch on or off and records who did it. The switch and its
 * audit row are written together, at high severity: flipping one changes
 * how the whole system behaves.
 *
 * Its time is the app's clock, which is what everything that asks how long
 * a switch has been on goes by. Set to the value it has already, it keeps
 * the time and the person of the last change. The audit log has both.
 */
export async function setSwitch(db: Executor, input: SetSwitchInput) {
  const updatedAt = getRouteRuntime().now()
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select({ value: systemSwitches.value })
      .from(systemSwitches)
      .where(eq(systemSwitches.key, input.key))
      .for('update')

    await tx
      .insert(systemSwitches)
      .values({
        key: input.key,
        value: input.value,
        updatedBy: input.actor.id,
        updatedAt,
      })
      .onConflictDoUpdate({
        target: systemSwitches.key,
        set: {
          value: input.value,
          ...(before?.value !== input.value && {
            updatedBy: input.actor.id,
            updatedAt,
          }),
        },
      })

    await writeAudit(tx, {
      actor: input.actor,
      action: 'system.switch.changed',
      entity: { type: 'system_switch', id: input.key },
      severity: 'high',
      trigger: input.trigger ?? 'manual',
      requestId: input.requestId,
      before: { value: before?.value ?? false },
      after: {
        value: input.value,
        ...(input.note !== undefined && { note: input.note }),
      },
    })
  })
}
