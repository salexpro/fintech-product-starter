import { NO_STATEMENT_AFTER_MS } from '../reconciliation/statement'
import { durationInWords, limitInWords } from '../shared/time-words'
import {
  alertKey,
  FLOWS,
  type AlertCheck,
  type Flow,
  type Problem,
} from './checks'
import { judgeFlow, TELLING_FROM, usualOf, WEEKS_BACK } from './quiet'
import { isWorkLate, problemsIn, type PlatformReading } from './rules'
import type { AlertTimings } from './timings'

/**
 * What is watched and how it stands, line by line, for the console. An
 * alert that never comes says nothing by itself: this shows that somebody
 * looked, and at what.
 */

export const WATCHED_STATUSES = [
  'fine',
  /** Not as it should be. Somebody is told if it goes on. */
  'soon',
  /** An alert about it is open. */
  'alert',
  /** There is nothing to tell it from, or not enough. */
  'cannot_tell',
] as const
export type WatchedStatus = (typeof WATCHED_STATUSES)[number]

export interface WatchedLine {
  /** The check, and for a flow which one. Unique in the list. */
  id: string
  name: string
  /** When somebody is told. */
  toldWhen: string
  /** How it stands. */
  now: string
  status: WatchedStatus
}

const FLOW_NAMES: Record<Flow, string> = {
  bank_deposits: 'Deposits from banks',
  bank_withdrawals: 'Withdrawals to banks',
  chain_sends: 'Sends on chain',
  share_orders: 'Share orders',
  conversions: 'Conversions',
}

const NOT_JUDGED =
  'Not judged while background work is stopped, nor right after.'

type Standing = Pick<WatchedLine, 'now' | 'status'>
const fine = (now: string): Standing => ({ now, status: 'fine' })
const soon = (now: string): Standing => ({ now, status: 'soon' })
const cannotTell = (now: string): Standing => ({ now, status: 'cannot_tell' })

/**
 * The lines, in the order of ALERT_CHECKS. `open` are the problems with an
 * open alert. What the reading has wrong is never called fine, also before
 * the next look opens an alert about it.
 *
 * No line has the count of a queue: a member of staff who is a customer too
 * could tell from it that one of theirs is in there.
 */
export function watchedLines(
  reading: PlatformReading,
  open: readonly Problem[],
  timings: AlertTimings,
  now: Date
): WatchedLine[] {
  const found = problemsIn(reading, open, timings, now)
  const ago = (at: Date) => `${durationInWords(+now - +at)} ago`
  const line = (
    words: Omit<WatchedLine, keyof Standing>,
    isAbout: (problem: Problem) => boolean,
    otherwise: Standing
  ): WatchedLine => ({
    ...words,
    ...(open.some(isAbout)
      ? { now: 'See the alert.', status: 'alert' }
      : found.some(isAbout)
        ? soon('Something is wrong. Somebody is told with the next look.')
        : otherwise),
  })
  const isOneOf =
    (...checks: AlertCheck[]) =>
    ({ check }: Problem) =>
      checks.includes(check)

  const { failingJobs, ledgerProof, scheduledRunAt, statements } = reading
  const proven = ledgerProof.at && ago(ledgerProof.at)
  const limit = {
    stop: limitInWords(timings.switchOnMs),
    job: limitInWords(timings.jobFailingMs),
    step: limitInWords(timings.workBehindMs),
    schedule: limitInWords(timings.scheduleLateMs),
    proof: limitInWords(timings.ledgerUnprovenMs),
    parked: limitInWords(timings.waitingMs.transfers),
    decision: limitInWords(timings.waitingMs.holds),
    statement: limitInWords(NO_STATEMENT_AFTER_MS),
  }

  return [
    line(
      {
        id: 'work_stopped',
        name: 'Background work',
        toldWhen: `It has been stopped, or a step of it paused, for ${limit.stop}`,
      },
      isOneOf('work_stopped'),
      reading.switchesOn.length === 0
        ? fine('Nothing is stopped.')
        : soon('It was stopped, or a step of it paused, a short while ago.')
    ),
    line(
      {
        id: 'job_failing',
        name: 'The jobs of background work',
        toldWhen: `One has failed again and again for ${limit.job}`,
      },
      isOneOf('job_failing'),
      failingJobs.length === 0
        ? fine('None has failed lately.')
        : soon('One has failed a short while ago.')
    ),
    line(
      {
        id: 'schedule_late',
        name: 'The schedule',
        toldWhen: `No scheduled run has ended for ${limit.schedule}`,
      },
      isOneOf('schedule_late'),
      scheduledRunAt
        ? fine(`The last run ended ${ago(scheduledRunAt)}.`)
        : cannotTell('No run has ended yet.')
    ),
    ...FLOWS.map((flow) =>
      line(
        {
          id: `flow_quiet:${flow}`,
          name: FLOW_NAMES[flow],
          toldWhen: `None comes through in a time in which ${TELLING_FROM} or more usually do`,
        },
        (problem) =>
          alertKey(problem) ===
          alertKey({ check: 'flow_quiet', subject: flow }),
        flowStanding(reading, flow, now)
      )
    ),
    line(
      {
        id: 'ledger_off',
        name: 'The ledger',
        toldWhen:
          ledgerProof.kind === 'sum'
            ? `It does not add up, or nobody has added it up for ${limit.proof}`
            : `Its two databases differ, do not answer, or were not compared for ${limit.proof}`,
      },
      isOneOf('ledger_off', 'ledger_unproven'),
      ledgerProof.kind === 'sum'
        ? proven
          ? fine(`It added up ${proven}.`)
          : cannotTell('It has not been added up yet.')
        : proven
          ? fine(`Its two databases were compared ${proven}.`)
          : cannotTell('Its two databases have not been compared yet.')
    ),
    line(
      {
        id: 'work_failed',
        name: 'Steps of background work',
        toldWhen: `One has used its last try, or has been due for ${limit.step}`,
      },
      isOneOf('work_failed', 'work_behind'),
      // Late and not found wrong: the stop is on, or a switch was changed
      isWorkLate(reading, timings)
        ? cannotTell(`They are late. ${NOT_JUDGED}`)
        : fine('None has given up, and none is late.')
    ),
    line(
      {
        id: 'money_waiting',
        name: 'Money that waits for a person',
        toldWhen: `A transfer, an order or a conversion is stuck, a transfer has been parked for ${limit.parked}, or a decision has waited for ${limit.decision}`,
      },
      isOneOf('money_waiting'),
      fine('Nothing has waited for too long.')
    ),
    line(
      {
        id: 'statements_late',
        name: 'Bank statements',
        toldWhen: `They are ${limit.statement} behind, or one did not pass its checks`,
      },
      isOneOf('statements_late'),
      statements.lastSequence === null
        ? cannotTell('None has come yet.')
        : fine('They come in.')
    ),
  ]
}

/** How a flow stands that nothing is found wrong with. */
function flowStanding(
  { flows }: PlatformReading,
  flow: Flow,
  now: Date
): Standing {
  const { lastAt } = flows[flow]
  const { status, window } = judgeFlow(flows[flow])
  const last = lastAt
    ? `The last one came ${durationInWords(+now - +lastAt)} ago.`
    : `None has come in the last ${WEEKS_BACK + 1} weeks.`
  switch (status) {
    case 'moving': {
      const usual = usualOf(window.before)
      return fine(
        window.hours === 1
          ? `${last} An hour usually has ${usual} or more.`
          : `${last} ${window.hours} hours usually have ${usual} or more.`
      )
    }
    case 'too_few':
      return cannotTell(
        `${last} They do not come often or regularly enough to tell when they stop.`
      )
    case 'quiet':
      // Not found wrong, so the stop is on, or was a short while ago
      return cannotTell(`${last} ${NOT_JUDGED}`)
  }
}
