import {
  alertKey,
  SEVERITY_OF,
  type AlertCheck,
  type AlertSeverity,
  type Problem,
} from './checks'
import { CLOCK_ROOM_MS, type AlertTimings } from './timings'

/**
 * What becomes of the alerts when the app has looked again. One problem
 * is one alert, however often it is seen. It ends when the problem is
 * gone and at no other time: a person can take it, after which an urgent
 * one is said again less often, and nobody can close it.
 */

/** An open alert, as far as its next step depends on it. */
export interface OpenAlert {
  id: string
  check: AlertCheck
  subject: string
  openedAt: Date
  /** Since when the problem has not been found. Null while it is. */
  clearSince: Date | null
  /** When somebody took it. */
  takenAt: Date | null
  /** When to say it again. */
  remindAt: Date
  /** What more of it counts from (countsFrom). Null for one without a size. */
  toldSize: number | null
}

export type AlertStep =
  /** A new problem. Somebody is told. */
  | { do: 'open'; problem: Problem; remindAt: Date }
  /** Still there. It is said again when `remind` is true. */
  | {
      do: 'keep'
      id: string
      problem: Problem
      remind: boolean
      /** Much bigger than when it was last said. Then it is said at once. */
      hasGrown: boolean
      remindAt: Date
      toldSize: number | null
    }
  /** Not there any more, for the first time. Nobody is told yet. */
  | { do: 'doubt'; id: string }
  /** Gone for long enough. Somebody is told that it is over. */
  | { do: 'close'; id: string }

/**
 * When an alert is said again, counted from now. The wait doubles: it is as
 * long as the alert has been open, or as somebody has had it.
 */
export function nextReminderAt(
  alert: { severity: AlertSeverity; openedAt: Date; takenAt: Date | null },
  timings: AlertTimings,
  now: Date
): Date {
  const { openedAt, severity, takenAt } = alert
  const waits = takenAt ? timings.remindTakenMs : timings.remindMs
  const { first, longest } = waits[severity]
  const sofar = +now - +(takenAt ?? openedAt)
  return new Date(+now + Math.min(Math.max(sofar, first), longest))
}

/**
 * Whether a time has come. One further ahead than the longest wait was noted
 * by a run whose clock was wrong, and counts as come.
 */
const hasCome = (at: number, now: Date, longestMs: number) =>
  at <= +now || at > +now + longestMs + CLOCK_ROOM_MS

/**
 * Whether there is so much more of it that it is news. Without this, five
 * hundred new failures would hide behind the one that is known since
 * yesterday. Below ten more it can wait for the next reminder.
 */
const hasGrownSince = (told: number | null, size: number | undefined) =>
  told !== null && size !== undefined && size >= 2 * told && size - told >= 10

/**
 * What more of it counts from: how big it was when it was last said, and once
 * half of that is gone, what is left. Five hundred new failures would hide
 * behind as many that were dealt with this morning.
 */
const countsFrom = (told: number | null, size: number | undefined) =>
  told !== null && size !== undefined && 2 * size <= told ? size : told

/**
 * The step of every alert that needs one. A problem that comes and goes
 * within `clearMs` stays one alert, and is not told anew each time.
 */
export function stepsFor(
  open: readonly OpenAlert[],
  problems: readonly Problem[],
  timings: AlertTimings,
  now: Date
): AlertStep[] {
  const found = new Map(problems.map((problem) => [alertKey(problem), problem]))
  const known = new Set(open.map(alertKey))

  const steps: AlertStep[] = open.flatMap((alert): AlertStep[] => {
    const problem = found.get(alertKey(alert))
    if (!problem) {
      if (alert.clearSince === null) return [{ do: 'doubt', id: alert.id }]
      const { clearMs } = timings
      const isOver = hasCome(+alert.clearSince + clearMs, now, clearMs)
      return isOver ? [{ do: 'close', id: alert.id }] : []
    }
    const hasGrown = hasGrownSince(alert.toldSize, problem.size)
    const severity = SEVERITY_OF[alert.check]
    const { longest } = timings.remindTakenMs[severity]
    const remind = hasGrown || hasCome(+alert.remindAt, now, longest)
    return [
      {
        do: 'keep',
        id: alert.id,
        problem,
        remind,
        hasGrown,
        remindAt: remind
          ? nextReminderAt({ ...alert, severity }, timings, now)
          : alert.remindAt,
        toldSize: countsFrom(alert.toldSize, problem.size),
      },
    ]
  })
  for (const [key, problem] of found) {
    if (known.has(key)) continue
    const alert = {
      severity: SEVERITY_OF[problem.check],
      openedAt: now,
      takenAt: null,
    }
    const remindAt = nextReminderAt(alert, timings, now)
    steps.push({ do: 'open', problem, remindAt })
  }
  return steps
}
