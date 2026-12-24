import { pausedHandlerOf } from '../outbox/events'
import {
  IMPORT_PROBLEMS,
  NO_STATEMENT_AFTER_MS,
} from '../reconciliation/statement'
import {
  durationInWords,
  limitInWords,
  utcTimeInWords,
} from '../shared/time-words'
import {
  ALERT_CHECKS,
  FLOWS,
  GIVEN_UP_QUEUES,
  LEDGER_PROBLEMS,
  SEVERITY_OF,
  WAITING_QUEUES,
  type AlertCheck,
  type AlertSeverity,
  type DecisionQueue,
  type Flow,
  type GivenUpQueue,
  type LedgerProblem,
  type Problem,
} from './checks'

/**
 * What is said about a problem, in the console and in the message that
 * leaves the app. Alerts are about the platform: no customer, no amount
 * and no id is ever in them, so a chat outside the app is a fine place
 * for one.
 */
export interface AlertWords {
  /** What is wrong, short. */
  title: string
  /** Since when, and what it means. */
  detail: string
  /** What to do about it. */
  todo: string
  /** Said when it is gone. */
  over: string
  /** The screen of the console to do it on, with its view. */
  screen: string
}

const FLOW_WORDS: Record<
  Flow,
  Pick<AlertWords, 'title' | 'over' | 'screen'>
> = {
  bank_deposits: {
    title: 'Deposits from banks have stopped',
    over: 'Deposits from banks settle again.',
    screen: '/ops/transfers?view=all',
  },
  bank_withdrawals: {
    title: 'Withdrawals to banks have stopped',
    over: 'Withdrawals to banks settle again.',
    screen: '/ops/transfers?view=all',
  },
  chain_sends: {
    title: 'Sends on chain have stopped',
    over: 'Sends on chain settle again.',
    screen: '/ops/transfers?view=all',
  },
  share_orders: {
    title: 'Share orders have stopped',
    over: 'Share orders fill again.',
    screen: '/ops/orders?view=all',
  },
  conversions: {
    title: 'Conversions have stopped',
    over: 'Conversions are confirmed again.',
    screen: '/ops/conversions?view=all',
  },
}

/** For what background work gave up on. */
const GIVEN_UP_WORDS: Record<GivenUpQueue, AlertWords> = {
  transfers: {
    title: 'Transfers wait for a person',
    detail: 'At least one is parked or stuck, and does not go on by itself.',
    todo: 'Open each one. Its page says what holds it and what to do.',
    over: 'No transfer is parked or stuck any more.',
    screen: '/ops/transfers?view=stuck',
  },
  orders: {
    title: 'Share orders wait for a person',
    detail:
      'At least one is still at the broker, and nothing asks about it any more. What it locked stays locked.',
    todo: 'Open each one. End it at the broker, or requeue the event that holds it back.',
    over: 'No order is stuck any more.',
    screen: '/ops/orders',
  },
  conversions: {
    title: 'Conversions wait for a person',
    detail:
      'At least one is still at the issuer, and nothing asks about it any more. What it locked stays locked.',
    todo: 'Open each one. Ask the issuer and have it polled again, or requeue the event that holds it back.',
    over: 'No conversion is stuck any more.',
    screen: '/ops/conversions',
  },
}

const DECISION_WORDS: Record<
  DecisionQueue,
  Pick<AlertWords, 'title' | 'todo' | 'screen'> & { none: string }
> = {
  holds: {
    title: 'Held withdrawals wait for a decision',
    todo: 'Release or reject each one. The customer only sees that it is in review.',
    none: 'No hold',
    screen: '/ops/holds',
  },
  travel_rule: {
    title: 'Sends wait for a Travel Rule decision',
    todo: 'Approve or reject each one.',
    none: 'No Travel Rule review',
    screen: '/ops/travel-rule',
  },
  approvals: {
    title: 'Requests wait for a second person',
    todo: 'Somebody other than the person who asked has to approve or decline each one.',
    none: 'No request',
    screen: '/ops/approvals',
  },
  breaks: {
    title: 'Differences with the bank are open',
    todo: 'Open each one. Its page says what to do.',
    none: 'No difference with the bank',
    screen: '/ops/reconciliation',
  },
}

type Waiting = Extract<Problem, { check: 'money_waiting' }>
const isGivenUp = (
  problem: Waiting
): problem is Extract<Waiting, { subject: GivenUpQueue }> =>
  (GIVEN_UP_QUEUES as readonly string[]).includes(problem.subject)

const list = (values: readonly number[]) =>
  values.length < 2
    ? values.join('')
    : `${values.slice(0, -1).join(', ')} and ${values.at(-1)}`

const since = (at: Date | null) => (at ? ` since ${utcTimeInWords(at)}` : '')

function stoppedWords({ subject, since: at }: Problem): AlertWords {
  const step = pausedHandlerOf(subject)
  const screen = '/ops/outbox'
  if (step === null) {
    return {
      title: 'Background work is stopped',
      detail: `The emergency stop has been on${since(at)}. No deposit, payout or order moves on until it is off.`,
      todo: 'Turn it off in the outbox, once what it was turned on for is solved.',
      over: 'Background work runs again.',
      screen,
    }
  }
  return {
    title: `The step ${step} is paused`,
    detail: `It has been paused${since(at)}. Every record that needs it waits.`,
    todo: 'Turn the pause off in the outbox, once what it was turned on for is solved.',
    over: `The step ${step} runs again.`,
    screen,
  }
}

const LEDGER_WORDS: Record<LedgerProblem, Omit<AlertWords, 'screen'>> = {
  does_not_add_up: {
    title: 'The ledger does not add up',
    detail: 'Its balances and its entries do not agree.',
    todo: 'Open the ledger. It lists what does not agree. Stop background work first if money could leave because of it.',
    over: 'The ledger adds up again.',
  },
  stores_differ: {
    title: 'The two databases of the ledger differ',
    detail: 'TigerBeetle and Postgres do not have the same journals.',
    todo: 'Open the ledger. For each journal it says what happened and what to do.',
    over: 'The two databases of the ledger agree again.',
  },
  unreachable: {
    title: 'The ledger does not answer',
    detail:
      'No balance can be read and nothing can be posted. What is under way waits, and new requests are refused.',
    todo: 'Look at the replicas of TigerBeetle, and at the network between them and the app.',
    over: 'The ledger answers again.',
  },
}

/**
 * For an alert that this version of the app knows nothing of: another one
 * opened it before a rollback, or the flow it is about was taken out. It
 * ends by itself, and must not stop the rest until then.
 */
const UNKNOWN: AlertWords = {
  title: 'Something this version of the app does not watch',
  detail: 'Another version of the app found it.',
  todo: 'Look at what was released or rolled back last.',
  over: 'This version of the app does not watch it.',
  screen: '/ops/alerts',
}

const includes = (all: readonly string[], one: string) => all.includes(one)

function isWatched({ check, subject }: Problem): boolean {
  if (check === 'flow_quiet') return includes(FLOWS, subject)
  if (check === 'money_waiting') return includes(WAITING_QUEUES, subject)
  if (check === 'ledger_off') return includes(LEDGER_PROBLEMS, subject)
  if (check === 'statements_late') return includes(IMPORT_PROBLEMS, subject)
  return includes(ALERT_CHECKS, check)
}

/** The words for a problem. */
export function wordsFor(problem: Problem): AlertWords {
  if (!isWatched(problem)) return UNKNOWN
  try {
    return wordsOf(problem)
  } catch {
    // Another version of the app wrote facts of another shape. One such alert
    // must not stop the watch, nor take down the list of the past ones
    return UNKNOWN
  }
}

/** How soon somebody has to look at it. */
export const severityOf = ({ check }: { check: AlertCheck }): AlertSeverity =>
  includes(ALERT_CHECKS, check) ? SEVERITY_OF[check] : 'today'

function wordsOf(problem: Problem): AlertWords {
  switch (problem.check) {
    case 'work_stopped':
      return stoppedWords(problem)
    case 'job_failing':
      return {
        title: `The job ${problem.subject} fails`,
        detail: `It has failed again and again${since(problem.since)}. What it moves on by itself waits.`,
        todo: 'Read its error in the log, under work.sweeper.failed. If it began with a release, revert what that changed and deploy.',
        over: `The job ${problem.subject} works again.`,
        screen: '/ops/outbox',
      }
    case 'work_behind': {
      const limit = limitInWords(problem.facts.limitMs)
      return {
        title: 'Background work does not get to everything',
        detail: `At least one step has been due for longer than ${limit}, and no run has done it.`,
        todo: 'Open the outbox and look at the oldest ones that are not done. If one has been processing for an hour, its worker stands still. If all are of one type, look at what was released last. If not, the runs have too little time: call /api/cron/tick more often.',
        over: 'Every step is done in time again, other than those that are paused.',
        screen: '/ops/outbox',
      }
    }
    case 'schedule_late': {
      const last = problem.facts.neverRan
        ? `No run has ended yet. The app has waited for one${since(problem.since)}.`
        : `No run has ended${since(problem.since)}.`
      return {
        title: 'The scheduled job does not run',
        detail: `${last} What is due now waits until somebody does something in the app.`,
        todo: 'Look at what calls /api/cron/tick: its schedule, its address and its secret.',
        over: 'The scheduled job runs again.',
        screen: '/ops/outbox',
      }
    }
    case 'flow_quiet': {
      // Said again hours later as well, so nothing in it counts from now
      const { hours, before } = problem.facts
      const window = hours === 1 ? 'hour' : `${hours} hours`
      return {
        ...FLOW_WORDS[problem.subject],
        detail: `Nothing has come through${since(problem.since)}. In the same ${window} of the last ${before.length} weeks, at least ${list(before)} came through.`,
        todo: 'Ask the provider whether it has a problem. Then look at the newest ones in the list, and see where they stop.',
      }
    }
    case 'ledger_off':
      return { ...LEDGER_WORDS[problem.subject], screen: '/ops/ledger' }
    case 'ledger_unproven':
      return problem.facts.proof === 'sum'
        ? {
            title: 'The ledger has not been added up',
            detail: `The daily proof has not come to its end${since(problem.since)}, so nobody knows whether the ledger is right.`,
            todo: 'Open the ledger, which adds it up again with more time. If it takes long there as well, an engineer has to look.',
            over: 'The ledger was added up again.',
            screen: '/ops/ledger',
          }
        : {
            title: 'The two databases of the ledger are not compared',
            detail: `The comparison of TigerBeetle with Postgres has not come to its end${since(problem.since)}, so nobody knows whether the two agree.`,
            todo: 'Look in the log for work.sweeper.failed. With no such line, the runs have too little time for it.',
            over: 'The two databases of the ledger were compared again.',
            screen: '/ops/ledger',
          }
    case 'work_failed':
      return {
        title: 'A step of background work gave up',
        detail:
          'At least one has used its last try. It holds back its record until somebody requeues it.',
        todo: 'Open the outbox and read the error. Requeue it once the cause is gone.',
        over: 'Every step that gave up was dealt with.',
        screen: '/ops/outbox',
      }
    case 'money_waiting': {
      if (isGivenUp(problem)) return GIVEN_UP_WORDS[problem.subject]
      const { none, ...words } = DECISION_WORDS[problem.subject]
      const limit = limitInWords(problem.facts.limitMs)
      return {
        ...words,
        detail: `At least one has waited for longer than ${limit}.`,
        over: `${none} waits for longer than ${limit} now.`,
      }
    }
    case 'statements_late': {
      const last =
        problem.subject === 'refused'
          ? 'The last one did not pass its checks, and the ones after it wait.'
          : `The last day they cover ended more than ${limitInWords(NO_STATEMENT_AFTER_MS)} ago.`
      return {
        title: 'Bank statements do not come in',
        detail: `${last} The days after it are not compared with the ledger.`,
        todo: 'Open reconciliation. It says what is wrong with the import.',
        over: 'Bank statements come in again.',
        screen: '/ops/reconciliation',
      }
    }
  }
}

export const SEVERITY_LABELS: Record<AlertSeverity, string> = {
  now: 'Now',
  today: 'Today',
}

export const ALERT_MESSAGE_KINDS = ['opened', 'reminder', 'closed'] as const
export type AlertMessageKind = (typeof ALERT_MESSAGE_KINDS)[number]

/** The text of a message, as it leaves the app. */
export function messageText(input: {
  kind: AlertMessageKind
  problem: Problem
  openedAt: Date
  isTaken: boolean
  /** Said again because there is much more of it, and not because it is time. */
  hasGrown?: boolean
  now: Date
  /** The page of the alerts, with its host. */
  link: string
}): string {
  const { hasGrown, isTaken, kind, link, now, problem } = input
  const { detail, over, title, todo } = wordsFor(problem)
  const lasted = durationInWords(+now - +input.openedAt)
  switch (kind) {
    case 'closed':
      return `Over after ${lasted}. ${over}\n${link}`
    case 'opened':
      return `${SEVERITY_LABELS[severityOf(problem)]}: ${title}.\n${detail}\n${todo}\n${link}`
    case 'reminder': {
      const taken = isTaken ? 'Somebody has taken it.' : 'Nobody has taken it.'
      const grown = hasGrown ? 'There is much more of it than before.\n' : ''
      return `${hasGrown ? 'Worse' : 'Still open'} after ${lasted}: ${title}. ${taken}\n${grown}${detail}\n${todo}\n${link}`
    }
  }
}
