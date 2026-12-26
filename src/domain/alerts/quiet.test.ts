import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  batchDaysOf,
  judgeFlow,
  QUIET_WINDOWS,
  TELLING_FROM,
  usualOf,
  WEEKS_BACK,
  type BatchDays,
  type FlowReading,
  type WindowDay,
} from './quiet'

const HOUR = 60 * 60_000
const NOW = new Date('2026-12-23T18:00:00Z')
const hoursAgo = (hours: number) => new Date(+NOW - hours * HOUR)

type PerWindow<Value> = Partial<Record<number, Value>>

/** A flow with the same in each window of every week before. */
const flow = (
  usual: PerWindow<number>,
  lastAt: Date | null = null,
  {
    steps = usual,
    days = {},
  }: { steps?: PerWindow<number>; days?: PerWindow<BatchDays> } = {}
): FlowReading => ({
  windows: QUIET_WINDOWS.map((window) => ({
    ...window,
    before: Array<number>(WEEKS_BACK).fill(usual[window.hours] ?? 0),
    steps: Array<number>(WEEKS_BACK).fill(steps[window.hours] ?? 0),
    days: days[window.hours],
  })),
  lastAt,
  until: NOW,
})

describe('usualOf', () => {
  it('is the second lowest, so one bank holiday does not blind the check', () => {
    expect(usualOf([20, 0, 18, 22])).toBe(18)
  })

  it('is low after two odd weeks, and then the flow is not judged', () => {
    expect(usualOf([20, 0, 0, 22])).toBe(0)
  })

  it('takes a flow that shrinks as it is, not as it was', () => {
    expect(usualOf([15, 30, 60, 120])).toBe(30)
  })

  it('knows nothing without weeks', () => {
    expect(usualOf([])).toBe(0)
    expect(usualOf([40])).toBe(0)
  })
})

describe('QUIET_WINDOWS', () => {
  it('waits longer than each window, and longer still for batches', () => {
    for (const window of QUIET_WINDOWS) {
      const { hours, quietAfterHours, batchesQuietAfterHours } = window
      expect(quietAfterHours).toBeGreaterThan(hours)
      expect(batchesQuietAfterHours ?? Infinity).toBeGreaterThan(
        quietAfterHours
      )
    }
  })
})

describe('judgeFlow', () => {
  const BUSY = { 1: 40, 3: 120, 6: 240, 12: 480, 24: 960 }
  const SLOW = { 3: 2, 6: 5, 12: TELLING_FROM, 24: 31 }

  it('finds a busy flow quiet after an hour and a half', () => {
    const at = (lastAt: Date) => judgeFlow(flow(BUSY, lastAt))
    expect(at(hoursAgo(1.49))).toMatchObject({ status: 'moving' })
    expect(at(hoursAgo(1.5))).toMatchObject({
      status: 'quiet',
      window: { hours: 1 },
    })
  })

  it('judges a slow flow on the shortest window that tells something', () => {
    const at = (lastAt: Date) => judgeFlow(flow(SLOW, lastAt))
    expect(at(hoursAgo(12.9))).toMatchObject({
      status: 'moving',
      window: { hours: 12 },
    })
    expect(at(hoursAgo(13)).status).toBe('quiet')
  })

  it('says so when a flow is too small to tell', () => {
    const verdict = judgeFlow(flow({ 24: TELLING_FROM - 1 }))
    expect(verdict).toMatchObject({ status: 'too_few', window: { hours: 24 } })
  })

  it('judges at the last look, and not at a time it knows nothing of', () => {
    const reading = flow(BUSY, hoursAgo(3))
    expect(judgeFlow(reading).status).toBe('quiet')
    const until = hoursAgo(2)
    expect(judgeFlow({ ...reading, until }).status).toBe('moving')
  })

  it('never calls a flow quiet that moved a moment ago, or has no history', () => {
    const count = fc.integer({ min: 0, max: 200 })
    const counts = fc.array(count, { maxLength: 4 })
    const days = fc.record({
      due: fc.integer({ min: 0, max: 28 }),
      missed: fc.integer({ min: 0, max: 28 }),
    })
    const flows = fc.record({
      windows: fc
        .tuple(
          ...QUIET_WINDOWS.map(() =>
            fc.record({ before: counts, steps: counts, days: fc.option(days) })
          )
        )
        .map((all) =>
          all.map((window, index) => ({
            ...QUIET_WINDOWS[index],
            ...window,
            days: window.days ?? undefined,
          }))
        ),
      lastAt: fc.option(
        fc.double({ min: 0, max: 100, noNaN: true }).map(hoursAgo)
      ),
      until: fc.constant(NOW),
    })
    fc.assert(
      fc.property(flows, (reading) => {
        const { status, window } = judgeFlow(reading)
        if (status !== 'quiet') return
        const { lastAt } = reading
        // Longer than the window itself, whichever it was judged on
        if (lastAt) expect(+lastAt).toBeLessThan(+hoursAgo(window.hours))
        // At least three of the four weeks had enough in it
        const enough = window.before.filter((one) => one >= TELLING_FROM)
        expect(enough.length).toBeGreaterThanOrEqual(window.before.length - 1)
        expect(enough.length).toBeGreaterThan(0)
      })
    )
  })

  it('needs a window', () => {
    const reading = { windows: [], lastAt: null, until: NOW }
    expect(() => judgeFlow(reading)).toThrow(RangeError)
  })
})

describe('a flow that comes in batches', () => {
  /** A file of 40 a day. The window of three hours has it, and longer ones. */
  const FILE = { 3: 40, 6: 40, 12: 40, 24: 40 }
  const steps = { 3: 1, 6: 1, 12: 1, 24: 1 }
  const at = (hours: number, days?: BatchDays) =>
    judgeFlow(flow(FILE, hoursAgo(hours), { steps, days: { 3: days } }))

  it('is judged when one comes at this time on nearly every day', () => {
    const everyDay = { due: 20, missed: 0 }
    expect(at(25, everyDay)).toMatchObject({
      status: 'quiet',
      window: { hours: 3 },
    })
    // It waits longer than for payments that come one by one
    expect(at(6.9, everyDay).status).toBe('moving')
    expect(at(7, everyDay)).toMatchObject({
      status: 'quiet',
      quietAfterHours: 7,
    })
  })

  it('gets longer still on the window of six hours, and is not judged on longer ones', () => {
    const everyDay = { due: 20, missed: 0 }
    const on = (hours: number, silent: number) =>
      judgeFlow(
        flow({ [hours]: 40 }, hoursAgo(silent), {
          steps: { [hours]: 1 },
          days: { [hours]: everyDay },
        })
      ).status
    expect(on(6, 12.9)).toBe('moving')
    expect(on(6, 13)).toBe('quiet')
    expect(on(12, 90)).toBe('too_few')
    expect(on(24, 90)).toBe('too_few')
  })

  it('may have missed one day, and no more', () => {
    expect(at(25, { due: 20, missed: 1 }).status).toBe('quiet')
    expect(at(25, { due: 20, missed: 2 }).status).toBe('too_few')
  })

  it('is not judged before it has come on ten days, nor without them', () => {
    expect(at(25, { due: 9, missed: 0 }).status).toBe('too_few')
    expect(at(25).status).toBe('too_few')
  })

  it('is judged as one that comes one by one where it comes often enough', () => {
    const often = { ...steps, 24: 10 }
    const reading = (hours: number) =>
      judgeFlow(flow(FILE, hoursAgo(hours), { steps: often }))
    expect(reading(25).status).toBe('moving')
    expect(reading(26)).toMatchObject({
      status: 'quiet',
      window: { hours: 24 },
    })
  })
})

describe('batchDaysOf', () => {
  /** Four weeks, the latest day first, which is a Tuesday. */
  const days = (isThere: (weekday: number, back: number) => boolean) =>
    Array.from({ length: 28 }, (_, index): WindowDay => {
      const weekday = (9 - (index % 7)) % 7
      const isOne = isThere(weekday, index)
      return { isThere: isOne, isOpen: true }
    })
  const isWorking = (weekday: number) => weekday >= 1 && weekday <= 5

  it('does not miss on Sunday what comes from Monday to Friday', () => {
    expect(batchDaysOf(days(isWorking))).toEqual({ due: 20, missed: 0 })
  })

  it('misses a day on which it did not come, though something else did', () => {
    const came = days((weekday, back) => isWorking(weekday) && back !== 8)
    expect(batchDaysOf(came)).toEqual({ due: 20, missed: 1 })
  })

  it('leaves out a day on which nothing came at all', () => {
    const came = days((weekday, back) => isWorking(weekday) && back !== 8)
    came[8].isOpen = false
    expect(batchDaysOf(came)).toEqual({ due: 19, missed: 0 })
  })

  it('takes a weekday on which one came once for no day of it', () => {
    const came = days((weekday, back) => weekday === 1 || back === 4)
    expect(batchDaysOf(came)).toEqual({ due: 4, missed: 0 })
  })

  it('knows nothing without days', () => {
    expect(batchDaysOf([])).toEqual({ due: 0, missed: 0 })
  })
})
