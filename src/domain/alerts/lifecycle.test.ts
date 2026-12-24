import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { alertKey, SEVERITY_OF, type Problem } from './checks'
import { nextReminderAt, stepsFor, type OpenAlert } from './lifecycle'
import { ALERT_TIMINGS } from './timings'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const NOW = new Date('2026-12-23T18:00:00Z')
const ago = (ms: number) => new Date(+NOW - ms)
const ahead = (ms: number) => new Date(+NOW + ms)

const STOPPED: Problem = {
  check: 'work_stopped',
  subject: 'outbox_paused',
  since: ago(31 * MINUTE),
  facts: {},
}
const DEAD: Problem = {
  check: 'work_failed',
  subject: 'events',
  since: null,
  facts: {},
}

const open = (change: Partial<OpenAlert> = {}): OpenAlert => ({
  id: 'a1',
  check: 'work_stopped',
  subject: 'outbox_paused',
  openedAt: ago(30 * MINUTE),
  clearSince: null,
  takenAt: null,
  remindAt: ahead(MINUTE),
  toldSize: null,
  ...change,
})

const steps = (alerts: OpenAlert[], problems: Problem[]) =>
  stepsFor(alerts, problems, ALERT_TIMINGS, NOW)

describe('stepsFor', () => {
  it('opens an alert for a new problem, and says when it is said again', () => {
    expect(steps([], [STOPPED, DEAD])).toEqual([
      { do: 'open', problem: STOPPED, remindAt: ahead(30 * MINUTE) },
      { do: 'open', problem: DEAD, remindAt: ahead(24 * HOUR) },
    ])
  })

  it('keeps one alert of a problem it knows, and is silent until the reminder', () => {
    expect(steps([open()], [STOPPED])).toEqual([
      {
        do: 'keep',
        id: 'a1',
        problem: STOPPED,
        remind: false,
        hasGrown: false,
        remindAt: ahead(MINUTE),
        toldSize: null,
      },
    ])
  })

  /** The hours between the messages of an alert that goes on for so long. */
  const waitsOf = (
    problem: Problem,
    change: Partial<OpenAlert>,
    days: number
  ) => {
    const waits: number[] = []
    let alert = open({
      ...change,
      check: problem.check,
      subject: problem.subject,
    })
    let now = alert.takenAt ?? alert.openedAt
    const until = +now + days * 24 * HOUR
    while (+now < until) {
      const at = nextReminderAt(
        { ...alert, severity: SEVERITY_OF[alert.check] },
        ALERT_TIMINGS,
        now
      )
      waits.push((+at - +now) / HOUR)
      alert = { ...alert, remindAt: at }
      now = at
    }
    return waits
  }

  it('says it again after twice as long each time, and less often once somebody took it', () => {
    expect(waitsOf(STOPPED, {}, 1)).toEqual([0.5, 0.5, 1, 2, 4, 4, 4, 4, 4])
    expect(waitsOf(STOPPED, { takenAt: NOW }, 4)).toEqual([
      4, 4, 8, 16, 24, 24, 24,
    ])
    expect(waitsOf(DEAD, {}, 3)).toEqual([24, 24, 24])
  })

  it('says it again when the time has come', () => {
    expect(steps([open({ remindAt: NOW })], [STOPPED])).toMatchObject([
      {
        do: 'keep',
        remind: true,
        hasGrown: false,
        remindAt: ahead(30 * MINUTE),
      },
    ])
  })

  it('does not hide many new ones behind the one that is known', () => {
    const step = (toldSize: number, size: number) => {
      const known = open({
        check: 'work_failed',
        subject: 'events',
        toldSize,
        remindAt: ahead(23 * HOUR),
      })
      const [kept] = steps([known], [{ ...DEAD, size }])
      return kept
    }
    expect(step(1, 500)).toMatchObject({ remind: true, hasGrown: true })
    expect(step(1, 11)).toMatchObject({ remind: true })
    expect(step(1, 10)).toMatchObject({ remind: false })
    // Twice as many as before, and not only ten more
    expect(step(100, 199)).toMatchObject({ remind: false })
    expect(step(100, 200)).toMatchObject({ remind: true })
    expect(step(500, 20)).toMatchObject({ remind: false })
    // It counts from what is left once half was dealt with, or five hundred
    // more would hide behind the five hundred of this morning
    expect(step(500, 251)).toMatchObject({ toldSize: 500 })
    expect(step(500, 250)).toMatchObject({ toldSize: 250 })
    expect(step(500, 1)).toMatchObject({ remind: false, toldSize: 1 })
    expect(step(0, 10)).toMatchObject({ remind: true, hasGrown: true })
  })

  it('waits before it says that something is over', () => {
    expect(steps([open()], [])).toEqual([{ do: 'doubt', id: 'a1' }])
    expect(steps([open({ clearSince: ago(10 * MINUTE - 1) })], [])).toEqual([])
    expect(steps([open({ clearSince: ago(10 * MINUTE) })], [])).toEqual([
      { do: 'close', id: 'a1' },
    ])
  })

  it('goes on when a run with a wrong clock has noted the times', () => {
    const far = ahead(30 * 24 * HOUR)
    expect(steps([open({ clearSince: far })], [])).toEqual([
      { do: 'close', id: 'a1' },
    ])
    expect(steps([open({ remindAt: far })], [STOPPED])).toMatchObject([
      { do: 'keep', remind: true },
    ])
  })

  it('does not take the clock of another machine, a little ahead, for a wrong one', () => {
    const second = 1000
    expect(steps([open({ clearSince: ahead(second) })], [])).toEqual([])
    // Taken, or said, by a run that began a second later than this one
    const next = ahead(24 * HOUR + second)
    const dead = { ...DEAD, check: 'work_failed', subject: 'events' } as const
    const known = open({ check: 'work_failed', subject: 'events' })
    expect(steps([{ ...known, remindAt: next }], [dead])).toMatchObject([
      { do: 'keep', remind: false },
    ])
  })

  it('goes on with the same alert when the problem comes back meanwhile', () => {
    const doubted = open({ clearSince: ago(9 * MINUTE) })
    expect(steps([doubted], [STOPPED])).toMatchObject([
      { do: 'keep', id: 'a1' },
    ])
  })

  it('does not remind while the problem is not there', () => {
    const due = open({ remindAt: ago(HOUR), clearSince: ago(MINUTE) })
    expect(steps([due], [])).toEqual([])
  })
})

/**
 * Plays a platform on which problems come and go, looked at every five
 * minutes, against the promises of an alert.
 */
describe('over a day of looks', () => {
  const SUBJECTS = [STOPPED, DEAD]
  const look = fc.record({
    found: fc.subarray(SUBJECTS),
    /** Somebody takes the first open alert after this look. */
    take: fc.boolean(),
  })

  it('has one alert for each problem, told once and over once', () => {
    fc.assert(
      fc.property(fc.array(look, { maxLength: 288 }), (looks) => {
        interface Row extends OpenAlert {
          lastFoundAt: number
          said: { kind: string; at: number }[]
          closedAt: number | null
        }
        const all: Row[] = []
        const isOpen = (row: Row) => row.closedAt === null

        looks.forEach(({ found, take }, index) => {
          const at = +NOW + index * 5 * MINUTE
          const now = new Date(at)
          const before = all.filter(isOpen)
          const result = stepsFor(before, found, ALERT_TIMINGS, now)

          for (const step of result) {
            if (step.do === 'open') {
              all.push({
                id: String(all.length),
                check: step.problem.check,
                subject: step.problem.subject,
                clearSince: null,
                takenAt: null,
                remindAt: step.remindAt,
                openedAt: now,
                toldSize: null,
                lastFoundAt: at,
                said: [{ kind: 'opened', at }],
                closedAt: null,
              })
              continue
            }
            const row = all.find(({ id }) => id === step.id)!
            if (step.do === 'doubt') row.clearSince = now
            if (step.do === 'close') {
              row.closedAt = at
              row.said.push({ kind: 'closed', at })
            }
            if (step.do === 'keep') {
              Object.assign(row, {
                clearSince: null,
                remindAt: step.remindAt,
                toldSize: step.toldSize,
                lastFoundAt: at,
              })
              if (step.remind) row.said.push({ kind: 'reminder', at })
            }
          }

          const rows = all.filter(isOpen)
          // One open alert for a problem, and none missing
          expect(new Set(rows.map(alertKey)).size).toBe(rows.length)
          for (const problem of found) {
            expect(rows.map(alertKey)).toContain(alertKey(problem))
          }
          if (take && rows[0]) rows[0].takenAt = now
        })

        for (const row of all) {
          const kinds = row.said.map(({ kind }) => kind)
          expect(kinds.filter((kind) => kind === 'opened')).toHaveLength(1)
          expect(kinds.filter((kind) => kind === 'closed')).toHaveLength(
            row.closedAt === null ? 0 : 1
          )
          if (row.closedAt !== null) {
            const clear = row.closedAt - row.lastFoundAt
            expect(clear).toBeGreaterThanOrEqual(ALERT_TIMINGS.clearMs)
          }
          // Never said twice within the first wait of its severity
          const spoken = row.said.filter(({ kind }) => kind !== 'closed')
          spoken.slice(1).forEach(({ at }, index) => {
            expect(at - spoken[index].at).toBeGreaterThanOrEqual(
              ALERT_TIMINGS.remindMs[SEVERITY_OF[row.check]].first
            )
          })
        }
      })
    )
  })
})
