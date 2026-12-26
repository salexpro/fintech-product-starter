import {
  batchDaysOf,
  comesInBatches,
  judgeFlow,
  QUIET_WINDOWS,
  SHIFTS_HOURS,
  STEP_MINUTES,
  WEEKS_BACK,
  type FlowReading,
  type FlowWindow,
} from '~domain/alerts/quiet'

/**
 * Flows of money for the tests of the silence rule: when their payments come,
 * and what a look would read of them. It counts in memory what readFlow counts
 * in the database (src/server/alerts/flows.ts), and flows.integration.test.ts
 * holds the two against each other.
 */

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR
/** The weeks that are looked back at, before the first look. */
const HISTORY = (WEEKS_BACK + 1) * 7 * DAY
/** A Monday. */
export const START = Date.UTC(2026, 0, 5)

const BETWEEN_LOOKS = 5 * MINUTE
const PER_STEP = (STEP_MINUTES * MINUTE) / BETWEEN_LOOKS
const LOOKS_AN_HOUR = HOUR / BETWEEN_LOOKS
const LOOKS_A_DAY = 24 * LOOKS_AN_HOUR

/** Evenly spread numbers from 0 to 1, always the same (mulberry32). */
export function dice(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
  }
}

/** What had come by each look, and what each look would read. */
export class SimulatedFlow {
  readonly from = START - HISTORY - 7 * DAY
  readonly came: Int32Array
  readonly steps: Int32Array
  readonly last: Float64Array

  constructor(times: readonly number[], days: number) {
    const looks = this.lookAt(START + (days + 1) * DAY)
    this.came = new Int32Array(looks)
    this.steps = new Int32Array(looks)
    this.last = new Float64Array(looks).fill(Number.NaN)
    const sorted = Float64Array.from(times).sort()
    let count = 0
    for (let look = 0; look < looks; look += 1) {
      while (sorted[count] <= this.timeOf(look)) count += 1
      this.came[look] = count
      if (count > 0) this.last[look] = sorted[count - 1]
      // A step ends at the look. The ones before it end two looks earlier
      const before = look - PER_STEP
      const isAny = before >= 0 && count > this.came[before]
      this.steps[look] = (this.steps[before] ?? 0) + Number(isAny)
    }
  }

  lookAt = (at: number) => Math.ceil((at - this.from) / BETWEEN_LOOKS)
  timeOf = (look: number) => this.from + look * BETWEEN_LOOKS
  lastAt = (look: number) => this.last[look]

  within(counts: Int32Array, look: number, hours: number) {
    return counts[look] - counts[look - hours * LOOKS_AN_HOUR]
  }

  /**
   * As readFlow has it: judged as of the look before, each window of a week
   * three times, and the fewest.
   */
  readingAt(look: number): FlowReading {
    const until = look - 1
    const weeks = Array.from({ length: WEEKS_BACK }, (_, week) =>
      SHIFTS_HOURS.map(
        (shift) => until - (week + 1) * 7 * LOOKS_A_DAY + shift * LOOKS_AN_HOUR
      )
    )
    const fewest = (counts: Int32Array, hours: number) =>
      weeks.map((ends) =>
        Math.min(...ends.map((end) => this.within(counts, end, hours)))
      )
    const windows = QUIET_WINDOWS.map((rule): FlowWindow => {
      const window = {
        ...rule,
        before: fewest(this.came, rule.hours),
        steps: fewest(this.steps, rule.hours),
      }
      const hasDays =
        rule.batchesQuietAfterHours !== null && comesInBatches(window)
      return hasDays
        ? { ...window, days: this.daysOf(until, rule.hours) }
        : window
    })
    const last = this.last[look]
    return {
      windows,
      lastAt: Number.isNaN(last) ? null : new Date(last),
      until: new Date(this.timeOf(until)),
    }
  }

  daysOf(until: number, hours: number) {
    return batchDaysOf(
      Array.from({ length: WEEKS_BACK * 7 }, (_, index) => {
        const end = until - (index + 1) * LOOKS_A_DAY
        return {
          isThere: SHIFTS_HOURS.every(
            (shift) =>
              this.within(this.came, end + shift * LOOKS_AN_HOUR, hours) > 0
          ),
          isOpen: this.within(this.came, end + 12 * LOOKS_AN_HOUR, 24) > 0,
        }
      })
    )
  }
}

/**
 * When a flow was found quiet, for each time it was, over the days from
 * `from`. One goes on until something comes through again.
 */
export function alarmsIn(
  times: readonly number[],
  { from = START, days }: { from?: number; days: number }
): number[] {
  const flow = new SimulatedFlow(times, (from - START) / DAY + days)
  const least = QUIET_WINDOWS[0].quietAfterHours * HOUR
  const alarms: number[] = []
  let quietSince: number | null = null
  const end = flow.lookAt(from + days * DAY)
  for (let look = flow.lookAt(from); look <= end; look += 1) {
    const now = flow.timeOf(look)
    const lastAt = flow.lastAt(look)
    if (quietSince !== null && lastAt > quietSince) quietSince = null
    // No flow is quiet before the shortest of the waits
    if (quietSince !== null || now - lastAt < least) continue
    if (judgeFlow(flow.readingAt(look)).status === 'quiet') {
      alarms.push(now)
      quietSince = now
    }
  }
  return alarms
}

export const isWeekday = (at: number) =>
  ![0, 6].includes(new Date(at).getUTCDay())
const daysOf = (days: number) =>
  Array.from(
    { length: days + HISTORY / DAY },
    (_, day) => START - HISTORY + day * DAY
  )

/** One by one at random, `perDay` of them, day and night. */
export function steady(perDay: number, days: number): number[] {
  const roll = dice(perDay)
  const came: number[] = []
  let at = START - HISTORY
  while (at < START + days * DAY) {
    at += (-Math.log(1 - roll()) * DAY) / perDay
    came.push(at)
  }
  return came
}

/** The same, but the app settles them only when a run comes. */
export const settledEvery = (minutes: number, came: readonly number[]) =>
  came.map((at) => Math.ceil(at / (minutes * MINUTE)) * minutes * MINUTE)

/** Batches of about 20, as often and for as long as payments take to pay out. */
export const batches = (perDay: number, days: number) => {
  const roll = dice(perDay + 1)
  return steady(perDay, days).flatMap((at) =>
    Array.from({ length: 20 }, () => at + roll() * 10 * MINUTE)
  )
}

/** Files of 40 at these hours of each weekday, up to `late` minutes off. */
export function files(
  hoursOn: (day: number) => readonly number[],
  late: number,
  days: number
): number[] {
  const roll = dice(late)
  return daysOf(days)
    .filter(isWeekday)
    .flatMap((day) =>
      hoursOn(day).flatMap((hour) => {
        const at = day + hour * HOUR + (2 * roll() - 1) * late * MINUTE
        return Array<number>(40).fill(at)
      })
    )
}
export const oneFile = () => [14.5]
export const everyHour = Array.from(Array(24).keys())

const hourThere = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: 'numeric',
  hourCycle: 'h23',
})
/** Whether New York has its winter time. Its clocks change twice a year. */
export const isWinterThere = (day: number) =>
  hourThere.format(day + 14 * HOUR) === '09'

/** 9:30 to 16:00 on weekdays in New York. */
export function market(perHour: number, days: number): number[] {
  const roll = dice(perHour)
  return daysOf(days)
    .filter(isWeekday)
    .flatMap((day) => {
      const opens = day + (isWinterThere(day) ? 14.5 : 13.5) * HOUR
      return Array.from(
        { length: Math.round(6.5 * perHour) },
        () => opens + roll() * 6.5 * HOUR
      )
    })
}
