import 'server-only'

import { and, eq, lte, sql } from 'drizzle-orm'

import {
  DEMO_LIMIT_CODES,
  DEMO_SWITCH_LIFETIME_MS,
  DEMO_SWITCH_NOTE,
  DEMO_SWITCH_REFUSAL_COPY,
  DEMO_SWITCH_TURN_ON_EVERY_MS,
} from '~domain/demo/limits'
import { withTx, type Db, type Tx } from '~server/db/client'
import { rateLimitBuckets, systemSwitches } from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'
import { setSwitch } from '~server/system/switches'

import { demoMode } from './mode'

/** The one allowance every switch shares, in the rate limit table. */
export const DEMO_SWITCH_ON_KEY = 'demo:switch-on'

/**
 * Refuses, in demo mode, a person turning a switch on when it is on
 * already, or when anyone turned any switch on less than an hour ago
 * (DEMO_SWITCH_TURN_ON_EVERY_MS). Without it one visitor as an ops
 * admin could keep the emergency stop on for good: turning it on again
 * moved the time its ten minutes count from, and once the demo turned
 * it off they could turn it straight back on. The allowance is one for
 * every switch: counted per switch, the stop and then a type's own
 * pause would hold that type for twenty minutes. With it, nothing is
 * held back more than DEMO_SWITCH_LIFETIME_MS in any hour.
 *
 * setSwitchRequest calls it in its transaction, under the switch's own
 * lock and after its checks, so a request refused for another reason
 * claims nothing. The time is kept in the rate limit table, under
 * DEMO_SWITCH_ON_KEY, which the nightly reset keeps: a reset gives
 * nobody a fresh turn.
 */
export async function claimDemoSwitchTurnOn(
  tx: Tx,
  input: { key: string; value: boolean; isOn: boolean; now: Date }
): Promise<void> {
  if (!demoMode() || !input.value) return
  if (input.isOn) {
    throw new ApiProblem({
      status: 409,
      code: DEMO_LIMIT_CODES.switch_already_on,
      detail: DEMO_SWITCH_REFUSAL_COPY.alreadyOn,
    })
  }
  const key = DEMO_SWITCH_ON_KEY
  const until = new Date(input.now.getTime() + DEMO_SWITCH_TURN_ON_EVERY_MS)
  // Claims the next hour, unless an earlier claim has not run out
  const claimed = await tx
    .insert(rateLimitBuckets)
    .values({ key, windowStart: input.now, count: 1, expiresAt: until })
    .onConflictDoUpdate({
      target: rateLimitBuckets.key,
      set: { windowStart: input.now, count: 1, expiresAt: until },
      setWhere: lte(rateLimitBuckets.expiresAt, input.now),
    })
    .returning({ key: rateLimitBuckets.key })
  if (claimed.length > 0) return

  const [held] = await tx
    .select({ expiresAt: rateLimitBuckets.expiresAt })
    .from(rateLimitBuckets)
    .where(eq(rateLimitBuckets.key, key))
  throw new ApiProblem({
    status: 429,
    code: DEMO_LIMIT_CODES.switch_once_an_hour,
    detail: DEMO_SWITCH_REFUSAL_COPY.onceAnHour,
    retryAfterSeconds: Math.ceil(
      ((held?.expiresAt.getTime() ?? until.getTime()) - input.now.getTime()) /
        1000
    ),
  })
}

/**
 * Turns off every switch that has been on for DEMO_SWITCH_LIFETIME_MS
 * or more: the emergency stop and the pauses of event types. For demo
 * mode only: runBackgroundWork calls it first, when demoMode() is on,
 * so the scheduled run and the next background run after a request
 * both clear it.
 *
 * Each one is changed as the system, with an audit row whose note says
 * why, under the same lock a person's change takes, and only if it is
 * still on and still old once that lock is held. Returns the keys it
 * turned off.
 */
export async function releaseDemoSwitches(
  db: Db,
  now: Date
): Promise<string[]> {
  const cutoff = new Date(now.getTime() - DEMO_SWITCH_LIFETIME_MS)
  const old = await db
    .select({ key: systemSwitches.key })
    .from(systemSwitches)
    .where(
      and(eq(systemSwitches.value, true), lte(systemSwitches.updatedAt, cutoff))
    )

  const released: string[] = []
  for (const { key } of old) {
    const done = await withTx(db, async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`system_switch:${key}`}, 0))`
      )
      const [row] = await tx
        .select()
        .from(systemSwitches)
        .where(eq(systemSwitches.key, key))
        .for('update')
      if (!row?.value || row.updatedAt > cutoff) return false
      await setSwitch(tx, {
        key,
        value: false,
        actor: { type: 'system', id: 'system' },
        trigger: 'system',
        note: DEMO_SWITCH_NOTE,
      })
      return true
    })
    if (done) released.push(key)
  }
  return released
}
