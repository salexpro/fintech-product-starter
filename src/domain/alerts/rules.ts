import { OUTBOX_PAUSED_SWITCH } from '../outbox/events'
import {
  IMPORT_PROBLEMS,
  type ImportProblem,
} from '../reconciliation/statement'
import {
  alertKey,
  DECISION_QUEUES,
  FLOWS,
  GIVEN_UP_QUEUES,
  type Flow,
  type LedgerProblem,
  type LedgerProof,
  type Problem,
  type WaitingQueue,
} from './checks'
import { judgeFlow, type FlowReading } from './quiet'
import type { AlertTimings } from './timings'

/** How the platform stands, as the watch reads it in one go. */
export interface PlatformReading {
  /** The switches that are on and stop work, and since when. */
  switchesOn: readonly { key: string; since: Date }[]
  /** When the emergency stop was last turned on or off. Null for never. */
  stopChangedAt: Date | null
  /** The same of any switch. */
  switchChangedAt: Date | null
  /** The jobs that have failed again and again, since when, and when last. */
  failingJobs: readonly { name: string; since: Date; lastAt: Date }[]
  /** When the app last looked, which was the start of a run. Null for never. */
  lastLookAt: Date | null
  /** When a scheduled run last came to its end. Null for never. */
  scheduledRunAt: Date | null
  /** Since when the app watches at all. */
  watchingSince: Date
  flows: Record<Flow, FlowReading>
  waiting: Record<WaitingQueue, { count: number; oldestAt: Date | null }>
  /** Outbox events that used their last attempt. */
  deadEvents: number
  /**
   * Since when the oldest outbox event is due that could run by now. Null
   * for none. Not one that is paused, or behind another of its record.
   */
  oldestDueAt: Date | null
  statements: {
    problem: ImportProblem | null
    /** The number of the last one that came in. Null for none. */
    lastSequence: number | null
  }
  /** What is wrong with it, as of its last proof and its last answer. */
  ledger: readonly LedgerProblem[]
  /** How it is proven, and when a proof last came to its end. */
  ledgerProof: { kind: LedgerProof; at: Date | null }
}

const HOUR = 60 * 60_000

/** Whether the emergency stop is on. */
export const isStopped = ({ switchesOn }: PlatformReading): boolean =>
  switchesOn.some(({ key }) => key === OUTBOX_PAUSED_SWITCH)

/**
 * A problem that may go on for a while before anybody is told, and is told
 * from then on until it is gone. The limit is only for the start: a stop
 * that was turned off and on again, or a queue whose oldest was dealt with,
 * is young again, and not over.
 */
const untilGone = (
  problem: Problem,
  isPastLimit: boolean,
  open: readonly Problem[]
): Problem[] =>
  isPastLimit || open.some((alert) => alertKey(alert) === alertKey(problem))
    ? [problem]
    : []

const stoppedWork = (
  { switchesOn }: PlatformReading,
  open: readonly Problem[],
  timings: AlertTimings,
  now: Date
): Problem[] =>
  switchesOn.flatMap(({ key, since }) =>
    untilGone(
      { check: 'work_stopped', subject: key, since, facts: {} },
      +now - +since >= timings.switchOnMs,
      open
    )
  )

/**
 * The jobs that have failed again and again for a while. Counted from the
 * first failure to the last, not to now: one failure says nothing until the
 * job has run again.
 */
const failingJobs = (
  reading: PlatformReading,
  open: readonly Problem[],
  timings: AlertTimings
): Problem[] =>
  reading.failingJobs.flatMap(({ name, since, lastAt }) =>
    untilGone(
      { check: 'job_failing', subject: name, since, facts: {} },
      +lastAt - +since >= timings.jobFailingMs,
      open
    )
  )

/**
 * Whether a step of background work was late already when the app last
 * looked. A run began there, and did not get to it. One that became due while
 * nothing ran is not late: the run that finds it will handle it.
 */
export const isWorkLate = (
  { lastLookAt, oldestDueAt }: PlatformReading,
  timings: AlertTimings
): boolean =>
  lastLookAt !== null &&
  oldestDueAt !== null &&
  +lastLookAt - +oldestDueAt >= timings.workBehindMs

/**
 * Whether steps of background work are due and the runs do not get to them:
 * they are too short for all there is, or a release took out the handler of
 * a type. Nothing fails then either.
 *
 * It is not found while the emergency stop is on, which has an alert of its
 * own, nor within the limit after a switch was changed, when everything is
 * still late. One that is known already goes on through both.
 */
function lateWork(
  reading: PlatformReading,
  open: readonly Problem[],
  timings: AlertTimings
): Problem[] {
  if (!isWorkLate(reading, timings)) return []
  const { lastLookAt, switchChangedAt } = reading
  const limitMs = timings.workBehindMs
  const isSettled =
    switchChangedAt === null || +lastLookAt! - +switchChangedAt >= limitMs
  return untilGone(
    {
      check: 'work_behind',
      subject: 'events',
      since: null,
      facts: { limitMs },
    },
    !isStopped(reading) && isSettled,
    open
  )
}

function lateSchedule(
  { scheduledRunAt, watchingSince }: PlatformReading,
  timings: AlertTimings,
  now: Date
): Problem[] {
  const since = scheduledRunAt ?? watchingSince
  if (+now - +since < timings.scheduleLateMs) return []
  const facts = { neverRan: scheduledRunAt === null }
  return [{ check: 'schedule_late', subject: 'schedule', since, facts }]
}

/**
 * The flows that have gone quiet.
 *
 * - One that was found quiet stays so until something comes through that is
 *   newer than the last one known then. The comparison alone would let it go
 *   at night, when nothing is usual.
 * - None is found quiet over hours in which the emergency stop was on:
 *   that is one problem, and the stop has an alert of its own.
 */
function quietFlows(
  reading: PlatformReading,
  open: readonly Problem[]
): Problem[] {
  const { flows, stopChangedAt } = reading
  return FLOWS.flatMap((flow): Problem[] => {
    const { lastAt } = flows[flow]
    const known = open.find(
      (alert): alert is Extract<Problem, { check: 'flow_quiet' }> =>
        alert.check === 'flow_quiet' && alert.subject === flow
    )
    if (known) {
      const { since, facts } = known
      if (lastAt !== null && (since === null || lastAt > since)) return []
      return [{ check: 'flow_quiet', subject: flow, since, facts }]
    }
    const { status, window, quietAfterHours } = judgeFlow(flows[flow])
    if (status !== 'quiet' || isStopped(reading)) return []
    const quietSince = +flows[flow].until - quietAfterHours * HOUR
    if (stopChangedAt !== null && +stopChangedAt > quietSince) return []
    const facts = { hours: window.hours, before: [...window.before] }
    return [{ check: 'flow_quiet', subject: flow, since: lastAt, facts }]
  })
}

/**
 * The queues that wait for a person.
 *
 * What background work gave up on is told until none is left: nothing
 * there moves by itself. A queue of decisions is seldom empty, and is told
 * for as long as one has waited past the limit.
 */
function waitingMoney(
  { waiting }: PlatformReading,
  open: readonly Problem[],
  timings: AlertTimings,
  now: Date
): Problem[] {
  const isPastLimit = (queue: WaitingQueue) => {
    const { oldestAt } = waiting[queue]
    return oldestAt === null || +now - +oldestAt >= timings.waitingMs[queue]
  }
  const isUsed = (queue: WaitingQueue) => waiting[queue].count > 0
  const since = null
  return [
    ...GIVEN_UP_QUEUES.filter(isUsed).flatMap((subject) => {
      const size = waiting[subject].count
      return untilGone(
        { check: 'money_waiting', subject, since, facts: {}, size },
        isPastLimit(subject),
        open
      )
    }),
    ...DECISION_QUEUES.filter(
      (queue) => isUsed(queue) && isPastLimit(queue)
    ).map((subject): Problem => {
      // Without a size: most of a busy queue is young, and no more of what is
      // late
      const facts = { limitMs: timings.waitingMs[subject] }
      return { check: 'money_waiting', subject, since, facts }
    }),
  ]
}

/**
 * Whether the bank's statements come in. Once told, it is told until one
 * has come in: a bank that does not answer the next time hides why its last
 * statement was refused.
 */
const missingStatements = (
  { statements }: PlatformReading,
  open: readonly Problem[]
): Problem[] =>
  IMPORT_PROBLEMS.filter(
    (problem) =>
      problem === statements.problem ||
      open.some(
        (alert) =>
          alert.check === 'statements_late' &&
          alert.subject === problem &&
          alert.facts.lastSequence === statements.lastSequence
      )
  ).map((subject) => ({
    check: 'statements_late',
    subject,
    since: null,
    facts: { lastSequence: statements.lastSequence },
  }))

/**
 * Everything that is wrong at `now`, one entry for each check and
 * subject. It looks at the reading and at what is open, and changes
 * nothing.
 */
export function problemsIn(
  reading: PlatformReading,
  open: readonly Problem[],
  timings: AlertTimings,
  now: Date
): Problem[] {
  const { deadEvents, ledger, ledgerProof } = reading
  const provenAt = ledgerProof.at ?? reading.watchingSince
  const problems = [
    ...stoppedWork(reading, open, timings, now),
    ...failingJobs(reading, open, timings),
    ...lateWork(reading, open, timings),
    ...lateSchedule(reading, timings, now),
    ...quietFlows(reading, open),
  ]
  // Since when is not known, only since when the app knows
  for (const subject of ledger) {
    problems.push({ check: 'ledger_off', subject, since: null, facts: {} })
  }
  if (+now - +provenAt >= timings.ledgerUnprovenMs) {
    problems.push({
      check: 'ledger_unproven',
      subject: 'ledger',
      since: provenAt,
      facts: { proof: ledgerProof.kind },
    })
  }
  if (deadEvents > 0) {
    problems.push({
      check: 'work_failed',
      subject: 'events',
      since: null,
      facts: {},
      size: deadEvents,
    })
  }
  return [
    ...problems,
    ...waitingMoney(reading, open, timings, now),
    ...missingStatements(reading, open),
  ]
}
