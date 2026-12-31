import type { HoldState } from '../compliance/holds'
import type { TransferState } from '../transfers/states'
import type { TravelRuleState } from '../travel-rule/record'
import type { PersonaKey } from './personas'

/**
 * The tour of the public demo: one payment of the visitor's own, from
 * the check that stops it to the books that show where it went.
 *
 * This file knows how far the payment is and what the visitor does
 * next. It is pure, so the server and the bar in the browser agree, and
 * a test can walk every way a payment can go. The words are in
 * src/components/demo/tour/words.ts, and the payment is found by
 * src/server/demo/tour.ts.
 *
 * Only types come from personas.ts: the browser loads this file, and
 * the people's addresses stay out of it (scripts/check-build.mjs).
 */
export const TOUR_STEPS = [
  /** As Jordan: send 25.00 ACUSD to an address the check watches. */
  'send',
  /** As Riley: let the payment go. */
  'decide',
  /** The exchange that receives it is told who pays. */
  'tell',
  /** The books show the money set aside, then gone. */
  'book',
] as const
export type TourStep = (typeof TOUR_STEPS)[number]

/** Where the tour starts, and where a payment is made. */
export const TOUR_FORM_PATH = '/app/withdraw'

/** What the tour asks Jordan to send, in ACUSD. */
export const TOUR_AMOUNT = '25.00'

/** What can keep Jordan from sending it. */
export const TOUR_OBSTACLES = [
  /** There is less: another visitor has spent it. Signing in adds some. */
  'balance',
  /** This browser has sent as much as Jordan may, until the nightly reset. */
  'limit',
] as const
export type TourObstacle = (typeof TOUR_OBSTACLES)[number]

/** How far the visitor's payment is, as the tour tells it. */
export const TOUR_STAGES = [
  /** Made. The check has not answered yet. */
  'checking',
  /** The check let it through, so nobody has to decide. */
  'unstopped',
  /** The check stopped it, and it waits for a person. */
  'held',
  /** Let go. The exchange has to know who pays before it leaves. */
  'telling',
  /** On its way out. */
  'leaving',
  /** It left, and the books say so. */
  'left',
  /** A person refused it. The customer has the money back. */
  'refused',
  /** Let go, and it did not go out. The customer has the money back. */
  'failed',
  /** Let go, and background work stopped at it. It waits for a person. */
  'parked',
] as const
export type TourStage = (typeof TOUR_STAGES)[number]

/** The states of the payment's own records. */
export interface TourFacts {
  transfer: TransferState
  /** Null when no check stopped it. */
  hold: HoldState | null
  /** Its Travel Rule record. Null for a bank payout, which has none. */
  record: TravelRuleState | null
}

/** Works the stage out from the records. */
export function tourStageOf({ transfer, hold, record }: TourFacts): TourStage {
  if (hold === null) return transfer === 'created' ? 'checking' : 'unstopped'
  if (hold === 'open') return 'held'
  if (hold === 'rejected') return 'refused'
  switch (transfer) {
    case 'submitting':
    case 'submitted':
      return 'leaving'
    case 'settled':
      return 'left'
    case 'rejected':
    case 'failed':
    case 'returned':
      return 'failed'
    case 'parked':
      return 'parked'
    default:
      // Released, and the next step has not run or waits for its record
      if (record === 'in_review') return 'parked'
      return record === null || record === 'satisfied' ? 'leaving' : 'telling'
  }
}

/** Whether background work still moves the payment by itself. */
export const isTourMoving = (stage: TourStage): boolean =>
  stage === 'checking' || stage === 'telling' || stage === 'leaving'

/**
 * After how long without a move a payment that moves by itself is late. Each
 * step says "within half a minute", and a busy minute may take twice that.
 */
export const TOUR_LATE_MS = 2 * 60 * 1000

const ENDED: readonly TourStage[] = ['left', 'refused', 'failed', 'parked']

/** The visitor's own payment: the first one since the start a check stopped. */
export interface TourPayment {
  transferId: string
  /** The hold that stopped it, or null. */
  holdId: string | null
  stage: TourStage
  /** Whether an exchange receives it, which has to be told who pays. */
  toExchange: boolean
  /** Whether it is large enough that two people decide. */
  twoPeople: boolean
  /** The open request for the second person, and who asked. */
  request: { approvalId: string; askedBy: PersonaKey | null } | null
  /** When it last moved, as an ISO string. The bar asks less often after. */
  changedAt: string
  /** Whether it should have moved by now (TOUR_LATE_MS). */
  late: boolean
}

/** A tour that is on. */
export interface Tour {
  payment: TourPayment | null
  /** The demo person who is signed in, or null for anyone else. */
  viewer: PersonaKey | null
  /** The furthest step the visitor has opened. */
  reached: TourStep
  /**
   * Whether somebody has paused the work the payment waits for: with the
   * emergency stop, or for that kind of event alone.
   */
  paused: boolean
  /** What keeps Jordan from sending what the tour asks for, if anything. */
  obstacle: TourObstacle | null
}

/** What the bar says, by the name of the words. */
export type TourSay =
  | 'send.form'
  | 'send.not_jordan'
  | 'send.short'
  | 'send.checking'
  | 'send.unstopped'
  | 'send.done'
  | 'decide.release'
  | 'decide.ask'
  | 'decide.asked'
  | 'decide.agree'
  | 'decide.not_staff'
  | 'decide.released'
  | 'decide.refused'
  | 'tell.waiting'
  | 'tell.done'
  | 'tell.failed'
  | 'tell.parked'
  | 'book.waiting'
  | 'paused'
  | 'late'
  | 'end.left'
  | 'end.left_away'
  | 'end.refused'
  | 'end.failed'
  | 'end.parked'
  | 'end.limit'

/** The way on: what its button is called, by name. */
export type TourWay =
  | 'as_jordan'
  | 'open_form'
  | 'back_to_form'
  | 'as_riley'
  | 'decide'
  | 'open_payment'
  | 'agree'
  | 'open_request'
  | 'tell'
  | 'open_record'
  | 'book'

export interface TourGo {
  way: TourWay
  to: string
  /** Who to go on as. Null for the person the visitor is now. */
  as: PersonaKey | null
}

/** Everything the bar needs to show. */
export interface TourNow {
  step: TourStep
  /** The step is done. The way on leads to the next one. */
  done: boolean
  /** Something happens by itself, and the visitor waits. */
  waiting: boolean
  /**
   * There is nothing to stay for, so the bar has its two ways out: the
   * payment came to its end, none can be made, or the wait is a long one.
   */
  ended: boolean
  say: TourSay
  /** Null when what to press next is on the page itself. */
  go: TourGo | null
}

/** The staff who may decide about a held payment. */
const DECIDERS: readonly (PersonaKey | null)[] = ['riley', 'morgan']
/** The staff who may look at one. */
const STAFF: readonly (PersonaKey | null)[] = [...DECIDERS, 'avery']

const holdPath = (payment: TourPayment) => `/ops/holds/${payment.holdId}`
const requestPath = (payment: TourPayment) =>
  `/ops/approvals/${payment.request?.approvalId}`
const recordPath = (payment: TourPayment) =>
  `/ops/travel-rule/${payment.transferId}`
const booksPath = (payment: TourPayment) =>
  `/ops/transfers/${payment.transferId}`

/** Whether the tour stops at the record: an exchange hears of the payment. */
const isTold = ({ toExchange, stage }: TourPayment) =>
  toExchange && stage !== 'refused'

/** The step a page belongs to, or null for a page that is part of none. */
function stepAt(path: string, payment: TourPayment | null): TourStep | null {
  if (path === TOUR_FORM_PATH) return 'send'
  if (payment === null) return null
  switch (path) {
    case `/app/transfers/${payment.transferId}`:
      return 'send'
    case holdPath(payment):
    case requestPath(payment):
      return 'decide'
    case recordPath(payment):
      return isTold(payment) ? 'tell' : null
    case booksPath(payment):
      return 'book'
    default:
      return null
  }
}

const later = (a: TourStep, b: TourStep): TourStep =>
  TOUR_STEPS.indexOf(a) > TOUR_STEPS.indexOf(b) ? a : b

/** The furthest step once the visitor is on this page. */
export function reachedAt(tour: Tour, path: string): TourStep {
  return later(tour.reached, stepAt(path, tour.payment) ?? 'send')
}

/** Whether the tour is about a payment that a check has stopped. */
const isStopped = (
  payment: TourPayment | null
): payment is TourPayment & { holdId: string } =>
  payment !== null && payment.holdId !== null

/** The step the bar is at: the page's own, or the furthest one opened. */
function stepOf(tour: Tour, path: string): TourStep {
  const { payment, viewer } = tour
  if (!isStopped(payment)) return 'send'
  const reached = reachedAt(tour, path)
  if (reached === 'book' && ENDED.includes(payment.stage)) return 'book'
  // A customer has done their part, whatever page they are on
  if (!STAFF.includes(viewer)) return 'send'
  if (payment.stage === 'held') return 'decide'
  // Staff who went back to a page of Jordan's are told their own step
  const here = stepAt(path, payment)
  return here === null || here === 'send' ? later(reached, 'decide') : here
}

/** What a step says of itself. The last one ends the tour once it is done. */
type StepNow = Omit<TourNow, 'step' | 'ended'> & { ended?: true }

/** The first step: the payment is made, and a check stops it. */
function sendStep(tour: Tour, path: string): StepNow {
  const { payment, viewer, obstacle } = tour
  const isJordan = viewer === 'jordan'
  const form = (way: TourWay): TourGo | null =>
    path === TOUR_FORM_PATH && isJordan
      ? null
      : { way, to: TOUR_FORM_PATH, as: isJordan ? null : 'jordan' }

  if (isStopped(payment)) {
    const as = DECIDERS.includes(viewer) ? null : 'riley'
    return {
      say: 'send.done',
      done: true,
      waiting: false,
      go: { way: 'decide', to: holdPath(payment), as },
    }
  }
  if (payment?.stage === 'checking') {
    return { say: 'send.checking', done: false, waiting: true, go: null }
  }
  if (!isJordan) {
    return {
      say: 'send.not_jordan',
      done: false,
      waiting: false,
      go: form('as_jordan'),
    }
  }
  if (obstacle === 'limit') {
    return {
      say: 'end.limit',
      done: false,
      waiting: false,
      ended: true,
      go: null,
    }
  }
  if (obstacle === 'balance') {
    // As Jordan again, also for Jordan: signing in adds some
    return {
      say: 'send.short',
      done: false,
      waiting: false,
      go: { way: 'as_jordan', to: TOUR_FORM_PATH, as: 'jordan' },
    }
  }
  return payment === null
    ? {
        say: 'send.form',
        done: false,
        waiting: false,
        go: form('open_form'),
      }
    : {
        say: 'send.unstopped',
        done: false,
        waiting: false,
        go: form('back_to_form'),
      }
}

/** The second step: a person decides, or two of them. */
function decideStep(
  { viewer }: Tour,
  payment: TourPayment,
  path: string
): StepNow {
  const open = { done: false, waiting: false }
  if (payment.stage !== 'held') {
    return {
      say: payment.stage === 'refused' ? 'decide.refused' : 'decide.released',
      done: true,
      waiting: false,
      go: isTold(payment)
        ? { way: 'tell', to: recordPath(payment), as: null }
        : { way: 'book', to: booksPath(payment), as: null },
    }
  }
  if (payment.request) {
    // Never the one who asked
    const second = payment.request.askedBy === 'morgan' ? 'riley' : 'morgan'
    const to = requestPath(payment)
    if (viewer !== second) {
      return {
        ...open,
        say: 'decide.asked',
        go: { way: second === 'morgan' ? 'agree' : 'as_riley', to, as: second },
      }
    }
    return {
      ...open,
      say: 'decide.agree',
      go: path === to ? null : { way: 'open_request', to, as: null },
    }
  }
  const to = holdPath(payment)
  if (!DECIDERS.includes(viewer)) {
    return {
      ...open,
      say: 'decide.not_staff',
      go: { way: 'as_riley', to, as: 'riley' },
    }
  }
  return {
    ...open,
    say: payment.twoPeople ? 'decide.ask' : 'decide.release',
    go: path === to ? null : { way: 'open_payment', to, as: null },
  }
}

/** The third step: the exchange that receives the money is told. */
function tellStep(payment: TourPayment, path: string): StepNow {
  const to = recordPath(payment)
  if (payment.stage === 'telling') {
    return {
      say: 'tell.waiting',
      done: false,
      waiting: true,
      go: path === to ? null : { way: 'open_record', to, as: null },
    }
  }
  return {
    say:
      payment.stage === 'parked'
        ? 'tell.parked'
        : payment.stage === 'failed'
          ? 'tell.failed'
          : 'tell.done',
    done: true,
    waiting: false,
    go: { way: 'book', to: booksPath(payment), as: null },
  }
}

const END_SAY = {
  left: 'end.left',
  refused: 'end.refused',
  failed: 'end.failed',
  parked: 'end.parked',
} as const satisfies Partial<Record<TourStage, TourSay>>

/** The last step: the money is set aside, then it leaves. */
function bookStep(payment: TourPayment, path: string): StepNow {
  const { stage } = payment
  const to = booksPath(payment)
  if (stage in END_SAY) {
    return {
      // Only the page of the payment has the postings to point at
      say:
        stage === 'left' && path !== to
          ? 'end.left_away'
          : END_SAY[stage as keyof typeof END_SAY],
      done: true,
      waiting: false,
      go: null,
    }
  }
  return {
    say: 'book.waiting',
    done: false,
    waiting: true,
    go: path === to ? null : { way: 'open_payment', to, as: null },
  }
}

/**
 * Where the visitor is in the tour, on this page: which step, whether
 * it is done, what the bar says and the way on.
 */
export function tourNow(tour: Tour, path: string): TourNow {
  const { payment } = tour
  const step = stepOf(tour, path)
  const now =
    step === 'send' || payment === null
      ? sendStep(tour, path)
      : step === 'decide'
        ? decideStep(tour, payment, path)
        : step === 'tell'
          ? tellStep(payment, path)
          : bookStep(payment, path)
  // What the visitor waits for does not come soon. They can stay, or go
  const delay = tour.paused ? 'paused' : payment?.late ? 'late' : null
  return {
    step,
    ended: step === 'book' && now.done,
    ...now,
    ...(now.waiting && delay ? { say: delay, ended: now.go === null } : {}),
  }
}

/**
 * How long one tour can stay on. The nightly reset ends it before that,
 * and the payment it follows with it.
 */
export const TOUR_LIFETIME_MS = 24 * 60 * 60 * 1000
