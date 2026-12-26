/**
 * Whether a flow has gone quiet. A job that was switched off by mistake
 * fails nothing and leaves nothing stuck, so no other check sees it. What
 * it does leave is silence, and silence shows only next to what is usual.
 *
 * Usual is the same hours of the same weekday, in the weeks before.
 */

/**
 * The windows a flow can be judged on, the shortest first.
 *
 * - `quietAfterHours`: how long nothing may have come through by then. That
 *   is longer than the window: two payments are never exactly a day apart.
 * - `fromSteps`: in how many steps of ten minutes something has to come, for
 *   payments that come one by one.
 * - `batchesQuietAfterHours`: how long nothing may have come of a flow that
 *   comes in batches. Null when such a flow is not judged on this window.
 */
export const QUIET_WINDOWS = [
  { hours: 1, quietAfterHours: 1.5, fromSteps: 5, batchesQuietAfterHours: 3 },
  { hours: 3, quietAfterHours: 4, fromSteps: 10, batchesQuietAfterHours: 7 },
  { hours: 6, quietAfterHours: 7, fromSteps: 10, batchesQuietAfterHours: 13 },
  {
    hours: 12,
    quietAfterHours: 13,
    fromSteps: 10,
    batchesQuietAfterHours: null,
  },
  {
    hours: 24,
    quietAfterHours: 26,
    fromSteps: 10,
    batchesQuietAfterHours: null,
  },
] as const satisfies readonly WindowRule[]

export interface WindowRule {
  hours: number
  quietAfterHours: number
  fromSteps: number
  batchesQuietAfterHours: number | null
}

/** How long a step is. What comes within one counts as one moment. */
export const STEP_MINUTES = 10

/** How many weeks back the same window is looked at. */
export const WEEKS_BACK = 4

/**
 * Each of those windows is counted three times: an hour earlier, at the same
 * time and an hour later. The fewest of the three are what it had. So a bank
 * that sends its file ten minutes late, or a market abroad whose clocks have
 * changed, does not look like one that stopped.
 */
export const SHIFTS_HOURS = [-1, 0, 1] as const

/**
 * From how many a window tells something. With fewer, one with nothing in it
 * is only chance (quiet.simulation.test.ts).
 */
export const TELLING_FROM = 15

/** From how many days it is known when a batch is to come. */
const TELLING_DAYS = 10

export interface FlowWindow extends WindowRule {
  /** What it had in the weeks before, the latest first. */
  before: readonly number[]
  /** In how many steps that came. */
  steps: readonly number[]
  /**
   * Of the last four weeks, the days on which something was to come in it,
   * and on how many of them nothing did (batchDaysOf). Only read of a flow
   * that comes in batches.
   */
  days?: BatchDays
}

export interface FlowReading {
  /** The windows of QUIET_WINDOWS, in their order. */
  windows: readonly FlowWindow[]
  /** When the last one came through. Null for none in all these weeks. */
  lastAt: Date | null
  /**
   * The moment it is judged at. It is when the app looked before this, since
   * a run looks first and asks the providers after: what came while the app
   * was away it does not know yet.
   */
  until: Date
}

export interface FlowVerdict {
  /** `too_few`: this flow has no window yet that tells anything. */
  status: 'moving' | 'quiet' | 'too_few'
  /** The window it was judged on, or the longest one. */
  window: FlowWindow
  /** How long nothing may have come through on that window. */
  quietAfterHours: number
}

/**
 * The second lowest of the weeks before. The lowest would let one bank
 * holiday blind the check for a month. A middle one would take a flow
 * that shrinks for one that stopped.
 */
export function usualOf(before: readonly number[]): number {
  return [...before].sort((a, b) => a - b)[1] ?? 0
}

/**
 * Whether what came in a window came in a few batches. Twenty payments in one
 * file are one event, and say as little about the next file as one payment
 * says about the next payment.
 */
export const comesInBatches = ({
  before,
  steps,
  fromSteps,
}: Pick<FlowWindow, 'before' | 'steps' | 'fromSteps'>): boolean =>
  usualOf(before) >= TELLING_FROM && usualOf(steps) < fromSteps

/** Whether a batch came on a day of the last four weeks, a window each. */
export interface WindowDay {
  /** Something came in the window, however it was shifted. */
  isThere: boolean
  /** Something came that day at all. On a bank holiday nothing does. */
  isOpen: boolean
}
export interface BatchDays {
  due: number
  missed: number
}

/**
 * On how many days a batch was to come, and on how many it did not. A weekday
 * counts when one has come on two of the last four, so a file that comes from
 * Monday to Friday is not missed on Sunday. The days are the latest first.
 */
export function batchDaysOf(days: readonly WindowDay[]): BatchDays {
  const all = { due: 0, missed: 0 }
  for (let weekday = 0; weekday < 7; weekday += 1) {
    const same = days.filter((_, index) => index % 7 === weekday)
    if (same.filter(({ isThere }) => isThere).length < 2) continue
    const open = same.filter(({ isOpen }) => isOpen)
    all.due += open.length
    all.missed += open.filter(({ isThere }) => !isThere).length
  }
  return all
}

/**
 * How long nothing may come through on this window. Null when it does not
 * tell anything: when too few come, or in batches at no fixed time.
 */
function waitOf(window: FlowWindow): number | null {
  if (usualOf(window.before) < TELLING_FROM) return null
  if (!comesInBatches(window)) return window.quietAfterHours
  const { due, missed } = window.days ?? { due: 0, missed: 0 }
  // One may be missed. A file that was late once would blind this for a month
  const isRegular = due >= TELLING_DAYS && missed <= 1
  return isRegular ? window.batchesQuietAfterHours : null
}

/**
 * Judges a flow on the shortest window that tells something, so a busy
 * one is found out within two hours and a slow one within a day or so.
 * Quiet is nothing at all: a flow that has only slowed down still moves.
 */
export function judgeFlow({
  windows,
  lastAt,
  until,
}: FlowReading): FlowVerdict {
  for (const window of windows) {
    const quietAfterHours = waitOf(window)
    if (quietAfterHours === null) continue
    const isQuiet =
      lastAt === null || +until - +lastAt >= quietAfterHours * 60 * 60_000
    return { status: isQuiet ? 'quiet' : 'moving', window, quietAfterHours }
  }
  const longest = windows.at(-1)
  if (!longest) throw new RangeError('A flow is judged on at least one window')
  const { quietAfterHours } = longest
  return { status: 'too_few', window: longest, quietAfterHours }
}
