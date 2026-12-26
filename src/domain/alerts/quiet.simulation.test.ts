import { describe, expect, it } from 'vitest'

import {
  alarmsIn,
  batches,
  DAY,
  everyHour,
  files,
  HOUR,
  isWinterThere,
  market,
  oneFile,
  settledEvery,
  START,
  steady,
} from '~test/support/flow-simulation'

import { QUIET_WINDOWS, TELLING_FROM } from './quiet'

/**
 * How often money that never stops is taken for money that did, and how soon
 * it is noticed when it does. The app looks every five minutes. The dice are
 * the same each time.
 */

const YEAR = 365

describe('money that never stops', () => {
  it.each(QUIET_WINDOWS.map(({ hours }) => (TELLING_FROM * 24) / hours))(
    'raises no alarm in two years, one by one, %d a day',
    (perDay) => {
      // Just enough for one of the windows, where chance is wrong most often
      const days = 2 * YEAR
      expect(alarmsIn(steady(perDay, days), { days })).toEqual([])
    }
  )

  it.each([
    ['one file a day', files(oneFile, 10, YEAR)],
    ['one file a day, up to an hour off', files(oneFile, 60, YEAR)],
    ['a file every six hours', files(() => [2, 8, 14, 20], 15, YEAR)],
    ['a file every hour', files(() => everyHour, 10, YEAR)],
    ['500 a day by a run every 15 min', settledEvery(15, steady(500, YEAR))],
    ['500 a day by a run every hour', settledEvery(60, steady(500, YEAR))],
    ['a market abroad whose clocks change', market(60, YEAR)],
    [
      'a file a day from abroad, where the clocks change',
      files((day) => [isWinterThere(day) ? 14.5 : 13.5], 45, YEAR),
    ],
  ])('raises none in a year: %s', (_, came) => {
    // The last day of these ends with their last one
    expect(alarmsIn(came, { days: YEAR - 3 })).toEqual([])
  })

  it.each([3, 5, 8, 12, 20, 40])(
    'raises one a month at most in batches at no fixed time, %d a day',
    (perDay) => {
      const alarms = alarmsIn(batches(perDay, YEAR), { days: YEAR })
      expect(alarms.length).toBeLessThanOrEqual(12)
    }
  )

  it.each([
    [9, 15],
    [15, 9],
  ])('raises two when a file moves from %d:00 to %d:00', (before, after) => {
    const moves = START + 60 * DAY
    const came = files((day) => [day < moves ? before : after], 10, 120)
    const alarms = alarmsIn(came, { days: 117 })
    expect(alarms.length).toBeLessThanOrEqual(2)
  })
})

describe('money that stops', () => {
  /** How many hours after `at` it is found when nothing comes from then on. */
  const foundAfter = (came: readonly number[], at: number) => {
    const until = came.filter((one) => one < at)
    const [alarm] = alarmsIn(until, { from: at, days: 7 })
    return (alarm - at) / HOUR
  }
  const noon = START + 35 * DAY + 12 * HOUR

  it.each([
    [2_000, 2],
    [400, 5],
    [100, 8],
    [40, 14],
    [20, 27],
  ])('is found, with %d a day, in less than %d hours', (perDay, hours) => {
    expect(foundAfter(steady(perDay, 60), noon)).toBeLessThan(hours)
  })

  it.each([
    ['500 a day by a run every 15 min', settledEvery(15, steady(500, 60)), 4],
    ['a file every hour', files(() => everyHour, 10, 60), 5],
    ['20 batches a day at no fixed time', batches(20, 60), 14],
    ['8 batches a day at no fixed time', batches(8, 60), 40],
  ])('is found although it comes in batches: %s', (_, came, hours) => {
    expect(foundAfter(came, noon)).toBeLessThan(hours)
  })

  const midnight = START + 36 * DAY
  it('is found about an hour after a file that does not come was due', () => {
    const found = foundAfter(files(oneFile, 10, 60), midnight)
    expect(found).toBeGreaterThan(15)
    expect(found).toBeLessThan(16)
  })

  it('is found as soon in the weeks after a bank holiday', () => {
    const holiday = midnight - 7 * DAY
    const came = files((day) => (day === holiday ? [] : [14.5]), 10, 60)
    expect(foundAfter(came, midnight)).toBeLessThan(16)
  })
})
