import type { ImportProblem } from '../reconciliation/statement'

/**
 * What the app watches, so that a person is told when money stops
 * moving. The console shows what waits to whoever opens it. An alert
 * goes out to somebody who has not.
 *
 * What decides is in rules.ts, after how long in timings.ts, and what is
 * said in words.ts. docs/alerts.md has the whole of it.
 */
export const ALERT_CHECKS = [
  /** Somebody stopped background work, and did not start it again. */
  'work_stopped',
  /** A job of background work fails again and again. */
  'job_failing',
  /** A step of background work is due, and nothing gets to it. */
  'work_behind',
  /** The scheduled job does not come. */
  'schedule_late',
  /** Nothing settles in a flow where something usually does. */
  'flow_quiet',
  /** The ledger does not add up, or does not answer. */
  'ledger_off',
  /** Nobody knows whether it does: its proof does not come to an end. */
  'ledger_unproven',
  /** A step of background work used its last try. */
  'work_failed',
  /** Money has waited for a person for too long. */
  'money_waiting',
  /** The bank's statements do not come in. */
  'statements_late',
] as const
export type AlertCheck = (typeof ALERT_CHECKS)[number]

/**
 * How soon somebody has to look. `now` is a stop, which reaches more
 * customers the longer it lasts. `today` is work that waits.
 */
export const ALERT_SEVERITIES = ['now', 'today'] as const
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number]

export const SEVERITY_OF = {
  work_stopped: 'now',
  job_failing: 'now',
  work_behind: 'now',
  schedule_late: 'now',
  flow_quiet: 'now',
  ledger_off: 'now',
  ledger_unproven: 'today',
  work_failed: 'today',
  money_waiting: 'today',
  statements_late: 'today',
} as const satisfies Record<AlertCheck, AlertSeverity>

/** The ways money moves that are watched for silence, each by itself. */
export const FLOWS = [
  'bank_deposits',
  'bank_withdrawals',
  'chain_sends',
  'share_orders',
  'conversions',
] as const
export type Flow = (typeof FLOWS)[number]

/** Background work has given up on what is in these. */
export const GIVEN_UP_QUEUES = ['transfers', 'orders', 'conversions'] as const
export type GivenUpQueue = (typeof GIVEN_UP_QUEUES)[number]

/** These wait for a decision, as part of a day's work. */
export const DECISION_QUEUES = [
  'holds',
  'travel_rule',
  'approvals',
  'breaks',
] as const
export type DecisionQueue = (typeof DECISION_QUEUES)[number]

/** Where money waits until a person does something. */
export const WAITING_QUEUES = [...GIVEN_UP_QUEUES, ...DECISION_QUEUES] as const
export type WaitingQueue = (typeof WAITING_QUEUES)[number]

/** What can be wrong with the ledger as a whole. */
export const LEDGER_PROBLEMS = [
  /** Its balances and its entries do not agree. */
  'does_not_add_up',
  /** TigerBeetle and Postgres do not have the same journals. */
  'stores_differ',
  /** TigerBeetle does not answer, so nothing can be posted. */
  'unreachable',
] as const
export type LedgerProblem = (typeof LEDGER_PROBLEMS)[number]

/** How the whole ledger is proven right, by where it is kept. */
export const LEDGER_PROOFS = [
  /** Every entry is added up, once a day. */
  'sum',
  /** TigerBeetle is compared with Postgres, by a job of its own. */
  'comparison',
] as const
export type LedgerProof = (typeof LEDGER_PROOFS)[number]

interface ProblemOf<Check extends AlertCheck, Subject extends string, Facts> {
  check: Check
  /** What of it: a switch, a flow, a queue. One alert is open for each. */
  subject: Subject
  /** Since when it is so, as far as the app can tell. */
  since: Date | null
  /** What the words are made of. JSON: it is kept with the alert. */
  facts: Facts
  /**
   * How many records are behind it, for a check that counts them. It only
   * decides when the alert is said again, and is itself never said.
   */
  size?: number
}
type NoFacts = Record<string, never>
interface Limit {
  /** At least one has waited for longer than this. */
  limitMs: number
}

/**
 * Something a check found wrong.
 *
 * What is said of one never has how many records are behind it, or since
 * when the oldest waits. Everybody reads the same alert, and a member of
 * staff can be a customer too: from "1 withdrawal, since 09:05" they could
 * tell that it is theirs (src/server/ops/own-records.ts). The screen it leads
 * to has both, without their own.
 */
export type Problem =
  /** The subject is the key of the switch. */
  | ProblemOf<'work_stopped', string, NoFacts>
  /** The subject is the name of the job. */
  | ProblemOf<'job_failing', string, NoFacts>
  | ProblemOf<'work_behind', 'events', Limit>
  | ProblemOf<'schedule_late', 'schedule', { neverRan: boolean }>
  | ProblemOf<
      'flow_quiet',
      Flow,
      {
        /** The length of the window nothing settled in. */
        hours: number
        /** The least that settled in it a week ago, two weeks ago, and so on. */
        before: number[]
      }
    >
  /** Two can be there at once, and each is told by itself. */
  | ProblemOf<'ledger_off', LedgerProblem, NoFacts>
  | ProblemOf<'ledger_unproven', 'ledger', { proof: LedgerProof }>
  | ProblemOf<'work_failed', 'events', NoFacts>
  | ProblemOf<'money_waiting', GivenUpQueue, NoFacts>
  | ProblemOf<'money_waiting', DecisionQueue, Limit>
  | ProblemOf<
      'statements_late',
      ImportProblem,
      {
        /** The number of the last one that came in. Null for none. */
        lastSequence: number | null
      }
    >

/** A problem, or the alert about it: one is open for each at a time. */
export const alertKey = (of: { check: AlertCheck; subject: string }) =>
  `${of.check}:${of.subject}`
