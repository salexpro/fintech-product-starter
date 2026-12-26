import { FLOWS, WAITING_QUEUES } from '~domain/alerts/checks'
import {
  QUIET_WINDOWS,
  WEEKS_BACK,
  type FlowReading,
} from '~domain/alerts/quiet'
import type { PlatformReading } from '~domain/alerts/rules'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

const each = <Key extends string, Value>(keys: readonly Key[], value: Value) =>
  Object.fromEntries(keys.map((key) => [key, value])) as Record<Key, Value>

/** A flow that usually has so many an hour, one by one, day and night. */
export const flowReading = (
  perHour: number,
  lastAt: Date | null,
  until: Date
): FlowReading => ({
  windows: QUIET_WINDOWS.map((window) => ({
    ...window,
    before: Array(WEEKS_BACK).fill(perHour * window.hours),
    steps: Array(WEEKS_BACK).fill(Math.min(perHour, 6) * window.hours),
  })),
  lastAt,
  until,
})

/** How a platform on which nothing is wrong reads at `now`. */
export function wellReading(
  now: Date,
  change: Partial<PlatformReading> = {}
): PlatformReading {
  const ago = (ms: number) => new Date(+now - ms)
  return {
    switchesOn: [],
    stopChangedAt: null,
    switchChangedAt: null,
    failingJobs: [],
    lastLookAt: ago(5 * MINUTE),
    scheduledRunAt: ago(10 * MINUTE),
    watchingSince: ago(90 * 24 * HOUR),
    flows: each(FLOWS, flowReading(20, ago(MINUTE), now)),
    waiting: each(WAITING_QUEUES, { count: 0, oldestAt: null }),
    deadEvents: 0,
    oldestDueAt: null,
    statements: { problem: null, lastSequence: 41 },
    ledger: [],
    ledgerProof: { kind: 'sum', at: ago(20 * HOUR) },
    ...change,
  }
}

/** The same on its first day: nothing has happened yet. */
export const newReading = (now: Date) =>
  wellReading(now, {
    lastLookAt: null,
    scheduledRunAt: null,
    watchingSince: new Date(+now - MINUTE),
    // Nothing has come through yet
    flows: each(FLOWS, flowReading(0, null, now)),
    statements: { problem: null, lastSequence: null },
    ledgerProof: { kind: 'sum', at: null },
  })
