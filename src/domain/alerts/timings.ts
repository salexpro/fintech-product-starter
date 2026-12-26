import type { AlertSeverity, WaitingQueue } from './checks'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** After how long something is a problem, and how often it is said. */
export interface AlertTimings {
  /** The app looks at most this often. */
  everyMs: number
  /** A switch that stops work may be on for this long. */
  switchOnMs: number
  /** This long between the first failure of a job and its last. */
  jobFailingMs: number
  /** A step of background work may be due for this long. */
  workBehindMs: number
  /** This long without a scheduled run that ended. */
  scheduleLateMs: number
  /** This long without a proof of the whole ledger that came to its end. */
  ledgerUnprovenMs: number
  /** How long the oldest of a queue may wait. */
  waitingMs: Record<WaitingQueue, number>
  /** A problem has to be gone for this long before it is said to be over. */
  clearMs: number
  /** When it is said again while nobody has taken it. */
  remindMs: Record<AlertSeverity, Wait>
  /** When it is said again after somebody took it. */
  remindTakenMs: Record<AlertSeverity, Wait>
}

/**
 * The first wait and the longest one. In between each is as long as all the
 * time before it: after 30 minutes, then after an hour, two, four.
 */
export interface Wait {
  first: number
  longest: number
}

/**
 * How far ahead a time may be that another run has noted: the clocks of two
 * machines differ a little, and a run may have waited since it read its own.
 * One that is further ahead comes from a clock that is wrong.
 */
export const CLOCK_ROOM_MS = MINUTE

/** The setting SCHEDULE_LATE_AFTER_MINUTES, unless it is set: three ticks. */
export const SCHEDULE_LATE_AFTER_MINUTES = 45

export const ALERT_TIMINGS: AlertTimings = {
  everyMs: 5 * MINUTE,
  switchOnMs: 30 * MINUTE,
  jobFailingMs: 30 * MINUTE,
  workBehindMs: HOUR,
  scheduleLateMs: SCHEDULE_LATE_AFTER_MINUTES * MINUTE,
  // It is made once a day, or on every run with the ledger in TigerBeetle
  ledgerUnprovenMs: 48 * HOUR,
  waitingMs: {
    // Somebody who is looking gets a while to act before the others are told
    transfers: HOUR,
    // Counted only once their own flow has waited for long
    orders: 0,
    conversions: 0,
    // A day of a reviewer's work
    holds: 24 * HOUR,
    travel_rule: 24 * HOUR,
    approvals: 24 * HOUR,
    breaks: 24 * HOUR,
  },
  clearMs: 10 * MINUTE,
  remindMs: {
    now: { first: 30 * MINUTE, longest: 4 * HOUR },
    today: { first: 24 * HOUR, longest: 24 * HOUR },
  },
  remindTakenMs: {
    now: { first: 4 * HOUR, longest: 24 * HOUR },
    today: { first: 24 * HOUR, longest: 24 * HOUR },
  },
}
